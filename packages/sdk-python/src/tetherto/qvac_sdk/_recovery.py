"""Brings the runtime back after its worker is lost: starts a worker, repeats
the owner's runtime settings, opens the sessions again under their ids and
loads the models that were loaded, one at a time. Calls wait for what they
need. A call in flight when the worker was lost has failed and is not sent
again.

Ports the JS SDK's `client/recovery.ts`; `BareRpcTransport` drives it. Load
requests stay in memory only: they can hold private URLs.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from typing import Any

from ._api import generate_client_request_id
from ._transport import held_model_change
from .deadlines import UNTRACKED_REQUEST_TYPES
from .errors import OWNER_HANDLE_ID, ModelHandleInvalidatedError, WorkerCrashedError

_logger = logging.getLogger("qvac")

MAX_LOSSES = 3
"""Losses in a row, with no request completed between them, after which
recovery stops."""
RESTART_DELAYS = (0.0, 0.0, 2.0)
"""Seconds before each start, by the number of losses in a row."""
MAX_MODEL_LOSSES = 2
"""Losses in a row a model was loading or busy in, after which it is not
loaded again."""

REQUESTS_WITHOUT_MODEL = frozenset({"deleteCache", "cancel"})
"""Requests whose `modelId` does not need the model loaded: `deleteCache` uses
it only to locate cache files on disk, and a `cancel` by model on a runtime
that no longer has the model finds nothing to cancel."""

Payload = dict[str, Any]


class _Gate:
    """Calls wait on it until it opens or fails."""

    def __init__(self) -> None:
        self._event = asyncio.Event()
        self._error: Exception | None = None

    @property
    def settled(self) -> bool:
        return self._event.is_set()

    def open(self) -> None:
        self._event.set()

    def fail(self, error: Exception) -> None:
        self._error = error
        self._event.set()

    async def wait(self) -> None:
        await self._event.wait()
        if self._error is not None:
            raise self._error


@dataclass
class _HeldModel:
    loads: dict[str | None, Payload] = field(default_factory=dict)
    """The load of each holder, by session id; None is the owner. The first one
    creates the model, the others share it."""
    reload: Payload | None = None
    """The last configuration change since the load."""
    running: set[object] = field(default_factory=set)
    losses: int = 0
    """Losses in a row the model may have caused."""


@dataclass
class _Server:
    request: Payload
    current_id: str


@dataclass
class _Progress:
    """A recovery that is under way."""

    runtime: _Gate = field(default_factory=_Gate)
    """Opens once the worker runs, with its settings and sessions."""
    models: dict[str, _Gate] = field(default_factory=dict)
    loading: str | None = None


def _needed_model(payload: Payload) -> str | None:
    if payload.get("type") in REQUESTS_WITHOUT_MODEL:
        return None
    model_id = payload.get("modelId")
    return model_id if isinstance(model_id, str) else None


class Recovery:
    def __init__(
        self,
        *,
        automatic: bool,
        connect: Callable[[], Awaitable[Any]],
        send: Callable[[Payload], Awaitable[Payload]],
        on_session_lost: Callable[[str], None],
        on_ended: Callable[[], None],
    ) -> None:
        """`send` sends a request without waiting for the recovery. `on_ended`
        runs when a lost worker's sessions and models are not coming back, and
        `on_session_lost` when one session is not."""
        self.automatic = automatic
        self._connect = connect
        self._send = send
        self._on_session_lost = on_session_lost
        self._on_ended = on_ended
        self._progress: _Progress | None = None
        self._task: asyncio.Task[None] | None = None
        # Bumped by each loss and by stop(), so an earlier attempt stops where it is.
        self._attempt = 0
        self._losses = 0
        self._sessions: dict[str, Payload] = {}
        self._models: dict[str, _HeldModel] = {}
        # Models recovery did not bring back, with the reason.
        self._failed: dict[str, Exception] = {}
        self._servers: dict[str, _Server] = {}
        self._hub_token: Payload | None = None
        self._suspended = False

    # ---- What to restore ---------------------------------------------------

    @contextmanager
    def track(self, payload: Payload) -> Iterator[Callable[[Payload], None]]:
        """Counts a request from its send to its end. Call the yielded function
        with the last response when the request completed."""
        kind = payload.get("type")
        is_work = kind not in UNTRACKED_REQUEST_TYPES
        model_id = _needed_model(payload)
        model = (
            self._models.get(model_id)
            if is_work and kind != "loadModel" and model_id is not None
            else None
        )
        entry = object()
        if model is not None:
            model.running.add(entry)

        def completed(response: Payload) -> None:
            self._record(payload, response)
            if not is_work or response.get("success") is False:
                return
            if model is not None:
                model.losses = 0
            if model is not None or kind == "loadModel":
                self._losses = 0

        try:
            yield completed
        finally:
            if model is not None:
                model.running.discard(entry)

    def _record(self, request: Payload, response: Payload) -> None:
        kind = request.get("type")
        if kind == "setHuggingFaceToken":
            self._hub_token = request if request.get("token") is not None else None
        elif kind in ("suspend", "resume"):
            self._suspended = kind == "suspend"
        elif kind == "openSession":
            self._sessions[request["sessionId"]] = request
        elif kind == "startRpcServer" and response.get("type") == kind:
            # The same port again: other machines and loaded models use the address.
            port = re.search(r":(\d+)$", response.get("url", ""))
            again = {**request, "port": int(port[1])} if port else request
            server_id = response["serverId"]
            self._servers[server_id] = _Server(again, server_id)
        elif kind == "stopRpcServer":
            stopped = request.get("serverId")
            for server_id, server in list(self._servers.items()):
                if stopped in (server_id, server.current_id):
                    del self._servers[server_id]

        change = held_model_change(request, response)
        if change is None:
            return
        model_id, held = change
        if held:
            self._record_load(model_id, request)
        else:
            self._record_unload(model_id, request.get("sessionId"))

    def _record_load(self, model_id: str, request: Payload) -> None:
        self._failed.pop(model_id, None)
        if "modelSrc" not in request:
            if model_id in self._models:
                self._models[model_id].reload = request
            return
        model = self._models.setdefault(model_id, _HeldModel())
        model.loads[request.get("sessionId")] = request

    def _record_unload(self, model_id: str, holder: str | None) -> None:
        self._failed.pop(model_id, None)
        model = self._models.get(model_id)
        if model is None:
            return
        model.loads.pop(holder, None)
        if not model.loads:
            del self._models[model_id]

    def forget_session(self, session_id: str) -> None:
        """The session is closing: nothing is restored for it."""
        self._sessions.pop(session_id, None)
        for model_id in list(self._models):
            self._record_unload(model_id, session_id)

    # ---- Calls made during a recovery --------------------------------------

    async def wait_for(self, payload: Payload) -> None:
        """Returns once `payload` can be sent. Raises when what it needs is not
        coming back."""
        model_id = _needed_model(payload)
        # A loss during the wait starts another recovery.
        while (progress := self._progress) is not None:
            await progress.runtime.wait()
            gate = progress.models.get(model_id) if model_id is not None else None
            if gate is None:
                break
            await gate.wait()
        if model_id is not None and model_id in self._failed:
            raise ModelHandleInvalidatedError(
                model_id,
                payload.get("sessionId", OWNER_HANDLE_ID),
                cause=self._failed[model_id],
            ) from self._failed[model_id]

    def with_current_ids(self, payload: Payload) -> Payload:
        """`payload` as the running worker knows it: a server started again has
        a new id there."""
        if payload.get("type") != "stopRpcServer":
            return payload
        server = self._servers.get(payload.get("serverId", ""))
        return payload if server is None else {**payload, "serverId": server.current_id}

    def unload_without_worker(self, payload: Payload) -> Payload | None:
        """The reply to an unload of a model that is not in the worker's
        memory: one waiting to be loaded again, or set aside. It is dropped
        here and no request is sent."""
        if payload.get("type") != "unloadModel" or payload.get("clearStorage"):
            return None
        model_id = payload["modelId"]
        progress = self._progress
        waiting = (
            progress is not None
            and model_id in progress.models
            and progress.loading != model_id
        )
        if not waiting and model_id not in self._failed:
            return None
        self._record_unload(model_id, payload.get("sessionId"))
        unloaded = model_id not in self._models
        if unloaded:
            self._settle(model_id)
        return {
            "type": "unloadModel",
            "success": True,
            "released": True,
            "unloaded": unloaded,
            "hasActiveModels": bool(self._models),
        }

    # ---- Recovery ----------------------------------------------------------

    def worker_lost(self, error: Exception) -> None:
        """The worker was lost. Starts restoring its state, or ends it."""
        if not self.automatic:
            self._end(error)
            return

        self._losses += 1
        progress = self._progress
        for model_id, model in self._models.items():
            if model.running or (progress and progress.loading == model_id):
                model.losses += 1
            model.running.clear()
        if self._losses >= MAX_LOSSES:
            _logger.error(
                "The worker was lost %d times in a row; its models are not loaded again",
                self._losses,
            )
            if isinstance(error, WorkerCrashedError):
                error.recoverable = False
            self._end(error)
            return

        if progress is None:
            progress = self._progress = _Progress()
        if progress.runtime.settled:
            progress.runtime = _Gate()
        progress.loading = None
        for model_id, model in list(self._models.items()):
            if model.losses >= MAX_MODEL_LOSSES:
                self._set_aside(model_id, error)
            elif model_id not in progress.models:
                progress.models[model_id] = _Gate()
        self._attempt += 1
        if not (progress.models or self._sessions or self._servers or self._hub_token):
            # Nothing to restore: the next call starts a worker.
            progress.runtime.open()
            self._progress = None
            self._suspended = False
            self._on_ended()
            return
        self._task = asyncio.ensure_future(self._run(self._attempt))

    def _end(self, error: Exception) -> None:
        self._forget(error)
        self._on_ended()

    def _forget(self, error: Exception) -> None:
        """Ends a recovery and forgets what it would restore. Calls waiting on
        it fail with `error`."""
        self._attempt += 1
        self._losses = 0
        ended, self._progress = self._progress, None
        self._sessions.clear()
        self._models.clear()
        self._failed.clear()
        self._servers.clear()
        self._hub_token = None
        self._suspended = False
        if ended is None:
            return
        ended.runtime.fail(error)
        for gate in ended.models.values():
            gate.fail(error)

    async def stop(self, error: Exception) -> None:
        """The owner closes the runtime. Returns once no start is under way."""
        self._forget(error)
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    async def _run(self, attempt: int) -> None:
        await asyncio.sleep(RESTART_DELAYS[self._losses])
        if attempt != self._attempt:
            return
        try:
            await self._restore(attempt)
        except Exception as error:
            # A loss during the attempt has started the next one.
            if attempt != self._attempt:
                return
            _logger.warning("The worker could not be restored: %s", error)
            self.worker_lost(error)

    async def _restore(self, attempt: int) -> None:
        progress = self._progress
        assert progress is not None
        await self._connect()

        if self._hub_token is not None:
            await self._send(self._hub_token)
        for server in list(self._servers.values()):
            try:
                response = await self._send(_renewed(server.request))
                server.current_id = response["serverId"]
            except Exception as error:
                if attempt != self._attempt:
                    return
                _logger.warning("An RPC server could not be started again: %s", error)
        for session_id, request in list(self._sessions.items()):
            try:
                await self._send(request)
            except Exception as error:
                if attempt != self._attempt:
                    return
                _logger.warning(
                    "Session %s could not be opened again: %s", session_id, error
                )
                self.forget_session(session_id)
                self._on_session_lost(session_id)
        if attempt != self._attempt:
            return
        progress.runtime.open()

        for model_id in self._load_order(progress):
            # Unloaded, or loaded by the app, while it waited.
            if model_id not in progress.models:
                continue
            progress.loading = model_id
            failure: Exception | None = None
            try:
                await self._load_again(model_id)
            except Exception as error:
                failure = error
            if attempt != self._attempt:
                return
            progress.loading = None
            if failure is not None and model_id in self._models:
                self._set_aside(model_id, failure)
            else:
                self._settle(model_id)

        if self._suspended:
            try:
                await self._send({"type": "suspend"})
            except Exception as error:
                _logger.warning("The runtime could not be suspended again: %s", error)
        if attempt == self._attempt:
            self._progress = None

    def _load_order(self, progress: _Progress) -> list[str]:
        """Models that did not run anything first, so a model that crashes
        again delays no other."""

        def suspect(model_id: str) -> bool:
            model = self._models.get(model_id)
            return model is not None and model.losses > 0

        return sorted(progress.models, key=suspect)

    async def _load_again(self, model_id: str) -> None:
        model = self._models.get(model_id)
        if model is None:
            return
        for holder, request in list(model.loads.items()):
            if holder is not None and holder not in self._sessions:
                continue
            response = await self._send({**_renewed(request), "withProgress": False})
            if not response.get("success") or response.get("modelId") != model_id:
                raise RuntimeError(
                    response.get("error") or f"Model {model_id} did not load again"
                )
        if model.reload is not None:
            await self._send(_renewed(model.reload))

    def _set_aside(self, model_id: str, error: Exception) -> None:
        """The model is not loaded again until the app loads it."""
        _logger.error("Model %s was not loaded again: %s", model_id, error)
        self._models.pop(model_id, None)
        self._failed[model_id] = error
        self._settle(model_id)

    def _settle(self, model_id: str) -> None:
        if self._progress is None:
            return
        gate = self._progress.models.pop(model_id, None)
        if gate is not None:
            gate.open()


def _renewed(request: Payload) -> Payload:
    return {**request, "requestId": generate_client_request_id()}


def stopped_readiness(
    last: Payload, reason: str, *, recoverable: bool, error_code: int | None
) -> Payload:
    """The last state of a runtime that ended: nothing it held is ready any
    more, and each model and capability names the reason."""
    code = {} if error_code is None else {"errorCode": error_code}
    changed_at = int(time.time() * 1000)
    return {
        "runtime": {
            "runtimeId": last["runtime"]["runtimeId"],
            "state": "stopped",
            "reason": reason,
            "recoverable": recoverable,
            **code,
        },
        "capabilities": [
            {
                "id": capability["id"],
                "version": capability["version"],
                "state": "registered",
                "modelIds": [],
                "reason": reason,
                **code,
            }
            for capability in last["capabilities"]
        ],
        "models": [
            (
                {
                    **model,
                    "state": "unloaded",
                    "reason": reason,
                    "changedAt": changed_at,
                    **code,
                }
                if model["state"] in ("ready", "loading", "unloading")
                else model
            )
            for model in last["models"]
        ],
    }
