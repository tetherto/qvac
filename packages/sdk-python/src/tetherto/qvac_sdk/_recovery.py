"""Brings the runtime back after its worker is lost: starts a worker and sends
it one `restore` request with the owner's settings, the open sessions and the
loads of the models that were loaded. Calls wait for what they need. A call in
flight when the worker was lost has failed and is not sent again.

Ports the JS SDK's `client/recovery.ts`; `BareRpcTransport` drives it. Load
requests stay in memory only: they can hold private URLs.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any

from ._transport import held_model_change
from .deadlines import UNTRACKED_REQUEST_TYPES
from .errors import OWNER_HANDLE_ID, ModelHandleInvalidatedError, WorkerCrashedError

_logger = logging.getLogger("qvac")

MAX_LOSSES = 3
"""Losses in a row, with no request completed between them, after which
recovery stops."""
RESTART_DELAYS = (0.0, 0.0, 2.0)
# Exit code of a worker that was told to stop: Ctrl-C reaches it along with the app.
STOPPED = 0
"""Seconds before each start, by the number of losses in a row."""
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


@dataclass
class _Progress:
    """A recovery that is under way."""

    runtime: _Gate = field(default_factory=_Gate)
    """Opens once the worker runs, with its settings and sessions."""
    models: dict[str, _Gate] = field(default_factory=dict)


def _needed_model(payload: Payload) -> str | None:
    if payload.get("type") in REQUESTS_WITHOUT_MODEL:
        return None
    # The worker answers an unload of a model that is not loaded yet, or was
    # set aside.
    if payload.get("type") == "unloadModel" and not payload.get("clearStorage"):
        return None
    model_id = payload.get("modelId")
    return model_id if isinstance(model_id, str) else None


class Recovery:
    def __init__(
        self,
        *,
        automatic: bool,
        connect: Callable[[], Awaitable[Any]],
        stream: Callable[[Payload], AsyncIterator[Payload]],
        on_ended: Callable[[], None],
    ) -> None:
        """`stream` sends a request without waiting for the recovery. `on_ended`
        runs when a lost worker's sessions and models are not coming back."""
        self.automatic = automatic
        self._connect = connect
        self._stream = stream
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
        self._servers: dict[str, Payload] = {}
        self._hub_token: str | None = None
        self._suspended = False

    # ---- What to restore ---------------------------------------------------

    def completed(self, request: Payload, response: Payload) -> None:
        """A request to the worker completed."""
        kind = request.get("type")
        if kind == "setHuggingFaceToken":
            self._hub_token = request.get("token")
        elif kind in ("suspend", "resume"):
            self._suspended = kind == "suspend"
        elif kind == "openSession":
            self._sessions[request["sessionId"]] = request
        elif kind == "startRpcServer" and response.get("type") == kind:
            # The same port again: other machines and loaded models use the address.
            port = re.search(r":(\d+)$", response.get("url", ""))
            again = {**request, "port": int(port[1])} if port else request
            self._servers[response["serverId"]] = again
        elif kind == "stopRpcServer":
            self._servers.pop(request.get("serverId", ""), None)

        if response.get("success") is not False and (
            kind == "loadModel"
            or (
                kind not in UNTRACKED_REQUEST_TYPES
                and request.get("modelId") in self._models
            )
        ):
            self._losses = 0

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
            self._settle(model_id)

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

    # ---- Recovery ----------------------------------------------------------

    def worker_lost(self, error: Exception) -> None:
        """The worker was lost. Starts restoring its state, or ends it."""
        if not self.automatic:
            self._end(error)
            return
        if getattr(error, "exit_code", None) == STOPPED:
            if isinstance(error, WorkerCrashedError):
                error.recoverable = False
            self._end(error)
            return

        self._losses += 1
        if self._losses >= MAX_LOSSES:
            _logger.error(
                "The worker was lost %d times in a row; its models are not loaded again",
                self._losses,
            )
            if isinstance(error, WorkerCrashedError):
                error.recoverable = False
            self._end(error)
            return

        progress = self._progress
        if progress is None:
            progress = self._progress = _Progress()
        if progress.runtime.settled:
            progress.runtime = _Gate()
        for model_id in self._models:
            if model_id not in progress.models:
                progress.models[model_id] = _Gate()
        self._attempt += 1
        if not (
            progress.models
            or self._sessions
            or self._servers
            or self._hub_token is not None
        ):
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

        async for response in self._stream(self._restore_request()):
            if attempt != self._attempt:
                return
            model_id = response.get("modelId")
            if model_id is None:
                progress.runtime.open()
            elif "error" in response:
                self._set_aside(model_id, RuntimeError(response["error"]))
            else:
                self._settle(model_id)
        if attempt != self._attempt:
            return
        self._progress = None
        for gate in progress.models.values():
            gate.open()

    def _restore_request(self) -> Payload:
        token = self._hub_token
        return {
            "type": "restore",
            **({} if token is None else {"huggingFaceToken": token}),
            "servers": [
                {"serverId": server_id, "request": request}
                for server_id, request in self._servers.items()
            ],
            "sessions": list(self._sessions.values()),
            "models": [
                {
                    "modelId": model_id,
                    "loads": list(model.loads.values()),
                    **({} if model.reload is None else {"reload": model.reload}),
                }
                for model_id, model in self._models.items()
            ],
            "suspended": self._suspended,
        }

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
