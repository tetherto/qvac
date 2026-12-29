r"""Production `tetherto.qvac_sdk._transport.Transport` implementation, backed by
`bare_rpc.RPC` (github.com/holepunchto/bare-rpc-python) over the worker's
bare-stow IPC (github.com/holepunchto/bare-stow-host-python).

The IPC multiplexes the bare-rpc byte stream with bare-stow's control frames:
the worker's `ready`, `error` and `exit`, and the client's `terminate`. A worker
that fails to start raises `WorkerStartupError`; one that faults or exits while
calls are in flight fails them with `WorkerCrashedError`, and closing the
transport fails them with `WorkerShutdownError`. A lost worker is replaced and
its sessions and models are restored (`_recovery`).

Starting the worker is not this module's job -- `start` is supplied by the
caller (see `tetherto.qvac_sdk.client`).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import sys
import time
import weakref
from collections.abc import (
    AsyncGenerator,
    AsyncIterable,
    AsyncIterator,
    Awaitable,
    Callable,
    Iterator,
)
from contextlib import contextmanager
from typing import Any

import bare_rpc
from bare_stow_host import IPC, WorkerError

from ._recovery import REQUESTS_WITHOUT_MODEL, Recovery, stopped_readiness
from ._transport import held_model_change
from .errors import (
    OWNER_HANDLE_ID,
    ModelHandleInvalidatedError,
    QvacError,
    SessionInvalidatedError,
    SetConfigFailedError,
    WorkerCrashedError,
    WorkerShutdownError,
    WorkerStartupError,
    reconstruct_error,
)

__all__ = ["BareRpcTransport", "WorkerStart"]

WorkerStart = Callable[[float], Awaitable[IPC]]
"""Starts the worker and returns its IPC once it signals ready within the given
number of seconds."""

# SIGKILL is not one: the system sends it to free memory, and a user can send it too.
_FAULT_SIGNALS = frozenset(
    {"SIGABRT", "SIGBUS", "SIGFPE", "SIGILL", "SIGSEGV", "SIGTRAP"}
)
# Windows reports a fault as its NTSTATUS error code, 0xC0000000 and above.
_WINDOWS_FAULT_CODE = 0xC0000000

DEFAULT_START_TIMEOUT = 60.0
"""Seconds a worker gets to start, from launch until it has applied its
configuration, when neither `timeout` nor the config's `rpcInitTimeoutMs` is set."""


def _startup_failed(err: WorkerError) -> WorkerStartupError:
    timed_out = err.code == "WORKER_TIMEOUT"
    return WorkerStartupError(
        (
            "Worker did not signal ready in time"
            if timed_out
            else "Worker failed before signalling ready"
        ),
        timed_out=timed_out,
        exit_code=err.exit_code,
        signal=err.signal_code,
        cause=err,
    )


def _ended_on_fault(error: WorkerCrashedError) -> bool:
    if error.signal is not None:
        return error.signal in _FAULT_SIGNALS
    code = error.exit_code
    return code is not None and code & 0xFFFFFFFF >= _WINDOWS_FAULT_CODE


def _platform() -> str:
    if sys.platform.startswith("linux"):
        return "linux"
    return sys.platform


def _json_or_raise(data: bytes) -> Any:
    """Parse a JSON payload; the SDK reports failures in-band as
    {"type": "error", ...} envelopes -- rebuild the typed error (or a generic
    RPCError) so callers get `isinstance`-able classes, not strings."""
    obj = json.loads(data.decode("utf-8"))
    if isinstance(obj, dict) and obj.get("type") == "error":
        raise reconstruct_error(obj)
    return obj


async def _iter_json_lines(chunks: AsyncIterator[bytes]) -> AsyncIterator[Any]:
    """Parse a stream of raw byte chunks into newline-delimited JSON values.

    Scans for newlines from a running offset and compacts the consumed prefix
    once per chunk, so a large frame arriving across many chunks (e.g. a big
    base64 audio buffer on a duplex stream) costs O(bytes), not O(chunks^2)
    from re-splitting a growing buffer on every chunk."""
    buffer = bytearray()
    start = 0
    async for chunk in chunks:
        buffer.extend(chunk)
        while True:
            nl = buffer.find(b"\n", start)
            if nl == -1:
                start = len(buffer)
                break
            line = bytes(buffer[start:nl])
            start = nl + 1
            if line.strip():
                yield _json_or_raise(line)
        if start:
            del buffer[:start]
            start = 0
    if buffer.strip():
        yield _json_or_raise(bytes(buffer))


def default_app_name() -> str | None:
    """The name this app's storage goes under when the config sets none:
    ``QVAC_APP_NAME``, the module run with ``python -m``, or the entry
    script's file name."""
    from_env = os.environ.get("QVAC_APP_NAME", "").strip()
    if from_env:
        return from_env
    spec = getattr(sys.modules.get("__main__"), "__spec__", None)
    module = getattr(spec, "name", None)
    if module:
        return module.removesuffix(".__main__")
    script = sys.argv[0] if sys.argv else ""
    if script and script not in ("-c", "-"):
        return os.path.basename(script)
    return None


class BareRpcTransport:
    """Starts a QVAC SDK worker with `start` and speaks to it via
    `bare_rpc.RPC`, satisfying `tetherto.qvac_sdk._transport.Transport`'s async
    call/call_stream/call_duplex shape directly.

    Closing it closes the RPC session, which terminates the worker through its
    IPC: the worker gets the grace period `start` gave it to stop, then is
    killed.
    """

    def __init__(
        self,
        start: WorkerStart,
        *,
        home_dir: str | None = None,
        config: dict[str, Any] | None = None,
    ) -> None:
        self._start = start
        # QVAC_HOME_DIR lets CI/tests pin the worker's storage root (models,
        # registry) to a cacheable, per-OS-explicit path instead of the
        # ambiguous expanduser("~") (which Windows resolves via USERPROFILE).
        self._home_dir = (
            home_dir or os.environ.get("QVAC_HOME_DIR") or os.path.expanduser("~")
        )
        # SDK runtime config (QvacConfig: cacheDirectory, loggerLevel,
        # swarmRelays, plugin/device defaults, ...), sent to the worker as an
        # `__init_config` message on connect -- the same mechanism the JS client
        # uses. QVAC_CACHE_DIR is a convenience env for the common cacheDirectory
        # override (e.g. a shared CI model cache).
        merged_config = dict(config or {})
        cache_dir = os.environ.get("QVAC_CACHE_DIR")
        if cache_dir and "cacheDirectory" not in merged_config:
            merged_config["cacheDirectory"] = cache_dir
        if "appName" not in merged_config:
            app_name = default_app_name()
            if app_name:
                merged_config["appName"] = app_name
        self._config: dict[str, Any] = merged_config
        self._closing = False
        self._starting: asyncio.Future[IPC] | None = None
        self._on_worker_lost: list[Callable[[], None]] = []
        self._watcher: asyncio.Future[None] | None = None
        # Model ids the owner loaded through this transport on the running
        # runtime, and the ones it loaded on a runtime that has since stopped.
        # An owner call naming a stopped one is refused locally until a load
        # returns that id again.
        self._owner_models: set[str] = set()
        self._invalid_owner_models: set[str] = set()
        # Sessions opened over this transport, however they were opened. They
        # end with its close and with the loss of its worker.
        self._sessions: weakref.WeakSet[Any] = weakref.WeakSet()
        self._recovery = Recovery(
            automatic=merged_config.get("recovery") != "manual",
            connect=self._reconnect,
            send=self._send,
            on_session_lost=self._end_session,
            on_ended=self._worker_not_replaced,
        )
        self._timeout: float | None = None
        self._reconnecting: asyncio.Future[None] | None = None
        self._worker_pid: int | None = None
        # How the last worker was lost, for the next one to report.
        self._last_exit: dict[str, Any] | None = None
        self._lost: bare_rpc.RPC | None = None
        self._recoverable = True
        self.ipc: IPC | None = None
        self.rpc: bare_rpc.RPC | None = None

    def on_worker_lost(self, callback: Callable[[], None]) -> None:
        """Registers `callback` to run each time a connected worker's RPC
        session ends on its own: the worker exited, crashed or was killed. A
        `close()` by this side does not count. It runs whether or not the
        worker is replaced."""
        self._on_worker_lost.append(callback)

    def track_session(self, session: Any) -> None:
        """Ends `session` (anything with `end(reason)`) when this transport
        closes, or loses its worker and does not restore the session."""
        self._sessions.add(session)

    def _end_sessions(self, reason: str) -> None:
        for session in list(self._sessions):
            session.end(reason)
        self._sessions.clear()

    def _end_session(self, session_id: str) -> None:
        for session in list(self._sessions):
            if getattr(session, "session_id", None) == session_id:
                session.end("crashed")

    def _check_session(self, payload: dict) -> None:
        """Refuses a call whose session ended while the call waited."""
        session_id = payload.get("sessionId")
        if session_id is None or payload.get("type") in ("openSession", "closeSession"):
            return
        for session in self._sessions:
            if getattr(session, "session_id", None) == session_id and session.ended:
                raise SessionInvalidatedError(session_id, session.ended)

    def record_held_model(self, model_id: str) -> None:
        """An owner load through this transport resolved to `model_id`."""
        self._invalid_owner_models.discard(model_id)
        self._owner_models.add(model_id)

    def release_held_model(self, model_id: str) -> None:
        """An owner unload through this transport released `model_id`."""
        self._owner_models.discard(model_id)

    def _invalidate_owner_models(self) -> None:
        self._invalid_owner_models |= self._owner_models
        self._owner_models.clear()

    def _track_owner_model(self, request: dict, response: Any) -> None:
        # Session replies are tracked by their session transport.
        if "sessionId" in request or not isinstance(response, dict):
            return
        change = held_model_change(request, response)
        if change is None:
            return
        model_id, held = change
        if held:
            self.record_held_model(model_id)
        else:
            self.release_held_model(model_id)

    def _check_owner_model(self, payload: dict) -> None:
        # Session payloads carry their session id; their session transport
        # tracks the models they load.
        if "sessionId" in payload:
            return
        if payload.get("type") in REQUESTS_WITHOUT_MODEL:
            return
        model_id = payload.get("modelId")
        if isinstance(model_id, str) and model_id in self._invalid_owner_models:
            raise ModelHandleInvalidatedError(model_id, OWNER_HANDLE_ID)

    async def connect(self, *, timeout: float | None = None) -> BareRpcTransport:
        """Starts the worker and hands it the home folder, config and runtime
        context. `timeout` bounds the whole start, in seconds; it defaults to
        the config's `rpcInitTimeoutMs`, then to 60 s."""
        if timeout is None:
            timeout_ms = self._config.get("rpcInitTimeoutMs")
            timeout = (
                timeout_ms / 1000
                if isinstance(timeout_ms, (int, float))
                and not isinstance(timeout_ms, bool)
                else DEFAULT_START_TIMEOUT
            )
        self._timeout = timeout
        if self._replaces_worker():
            await self._reconnect()
            return self
        self._closing = False
        try:
            await self._start_worker(timeout)
        except BaseException:
            await self.close()
            raise
        return self

    async def _start_worker(self, timeout: float) -> None:
        self.ipc = None
        self.rpc = None
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        # Held so close() can cancel a start that has not signalled ready;
        # bare-stow-host closes the worker of a cancelled start.
        starting = asyncio.ensure_future(self._start(timeout))
        self._starting = starting
        try:
            self.ipc = await starting
        except asyncio.CancelledError as err:
            if not (self._closing and starting.cancelled()):
                raise
            raise WorkerShutdownError(cause=err) from err
        except WorkerError as err:
            raise _startup_failed(err) from err
        finally:
            self._starting = None
        if self._closing:
            await self.ipc.close()
            raise WorkerShutdownError()
        rpc = bare_rpc.RPC(self.ipc)
        try:
            init: dict[str, Any] = {
                "type": "__init_config",
                "homeDir": self._home_dir,
                "runtimeContext": {"platform": _platform()},
            }
            if self._config:
                init["config"] = self._config
            if self._last_exit is not None:
                init["processExits"] = [self._last_exit]
            reply = json.loads(
                await asyncio.wait_for(
                    rpc.request(command=0, data=json.dumps(init).encode("utf-8")),
                    deadline - loop.time(),
                )
            )
            if not reply.get("success"):
                raise SetConfigFailedError(reply.get("error"))
        except asyncio.TimeoutError as err:
            await rpc.close()
            raise WorkerStartupError(
                "Worker did not apply its configuration in time", timed_out=True
            ) from err
        except WorkerError as err:
            await rpc.close()
            raise _startup_failed(err) from err
        except BaseException:
            await rpc.close()
            raise
        self._worker_pid = reply.get("pid")
        self._recoverable = True
        self.rpc = rpc
        self._watcher = asyncio.ensure_future(self._watch(rpc))

    async def _reconnect(self) -> None:
        """Replaces a lost worker, once for all the calls that need it."""
        if self._reconnecting is None:
            if self.rpc is not self._lost:
                return
            assert self._timeout is not None
            starting = asyncio.ensure_future(self._replace_worker(self._timeout))
            self._reconnecting = starting
            starting.add_done_callback(self._reconnected)
        await asyncio.shield(self._reconnecting)

    async def _replace_worker(self, timeout: float) -> None:
        lost = self.rpc
        if lost is not None:
            await lost.close()
        try:
            await self._start_worker(timeout)
        except BaseException:
            # Still lost: the next call that needs a worker starts one.
            self.rpc = lost
            raise

    def _reconnected(self, starting: asyncio.Future[None]) -> None:
        self._reconnecting = None
        # Nobody may be waiting for it any more.
        if not starting.cancelled():
            starting.exception()

    async def close(self) -> None:
        self._closing = True
        if self._starting is not None:
            self._starting.cancel()
        await self._recovery.stop(WorkerShutdownError())
        if self._reconnecting is not None:
            await asyncio.wait([self._reconnecting])
        self._end_sessions("shutdown")
        self._invalidate_owner_models()
        if self.rpc is not None:
            await self.rpc.close()
        elif self.ipc is not None:
            await self.ipc.close()

    async def _watch(self, rpc: bare_rpc.RPC) -> None:
        # The session ends when the worker's IPC ends or fails, and when
        # close() closes it; only the first two are a lost worker. A session
        # replaced by a later connect() is no longer this transport's worker.
        cause: Exception | None = None
        try:
            await rpc.wait()
        except Exception as err:
            cause = err
        self._worker_lost(rpc, cause)

    def _worker_lost(
        self, rpc: bare_rpc.RPC, cause: Exception | None
    ) -> WorkerCrashedError:
        """Handles the loss once, for whichever notices it first: the watcher
        or a call in flight, which must find it handled when it fails."""
        if isinstance(cause, WorkerError):
            error = WorkerCrashedError(cause.exit_code, cause.signal_code, cause=cause)
        else:
            exit_code = self.ipc.exit_code if self.ipc is not None else None
            error = WorkerCrashedError(exit_code, cause=cause)
        if rpc is self.rpc and rpc is not self._lost and not self._closing:
            self._lost = rpc
            if self._worker_pid is not None:
                self._last_exit = {
                    "pid": self._worker_pid,
                    "reason": "crashed" if _ended_on_fault(error) else "unknown",
                    "at": int(time.time() * 1000),
                }
            self._recovery.worker_lost(error)
            self._recoverable = error.recoverable
            for callback in list(self._on_worker_lost):
                callback()
        error.recoverable = self._recoverable
        return error

    def _worker_not_replaced(self) -> None:
        self._end_sessions("crashed")
        self._invalidate_owner_models()

    async def model_restored(self, model_id: str | None) -> bool:
        """After a worker was lost: returns once its replacement runs, and has
        loaded `model_id` when one is given. False when neither will."""
        if not self._recovery.automatic or not self._recoverable:
            return False
        try:
            await self._ready({"modelId": model_id})
        except QvacError:
            return False
        return True

    def _call_failed(self, rpc: bare_rpc.RPC, err: Exception) -> QvacError:
        if self._closing:
            return WorkerShutdownError(cause=err)
        return self._worker_lost(rpc, err)

    @contextmanager
    def _session_errors(self, rpc: bare_rpc.RPC) -> Iterator[None]:
        """Raises the SDK's error for a call that the end of the session cut
        off. bare-rpc fails calls with `CHANNEL_CLOSED` when the session ends
        without a worker fault: on `close()`, or when the worker reported its
        exit and its IPC ended, as on SIGTERM."""
        try:
            yield
        except WorkerError as err:
            raise self._call_failed(rpc, err) from err
        except bare_rpc.RPCError as err:
            if err.code != "CHANNEL_CLOSED" or isinstance(err, bare_rpc.RPCRemoteError):
                raise
            raise self._call_failed(rpc, err) from err

    async def __aenter__(self) -> BareRpcTransport:
        return await self.connect()

    async def __aexit__(self, *exc: object) -> None:
        await self.close()

    # ---- Transport protocol ----------------------------------------------

    def _require_rpc(self) -> bare_rpc.RPC:
        if self.rpc is None:
            raise RuntimeError("BareRpcTransport used before connect()")
        return self.rpc

    async def _ready(self, payload: dict) -> bare_rpc.RPC:
        """The RPC session to send `payload` on, once a lost worker is replaced
        and has what the call needs."""
        await self._recovery.wait_for(payload)
        self._check_session(payload)
        self._check_owner_model(payload)
        if self._replaces_worker():
            await self._reconnect()
        return self._require_rpc()

    def _replaces_worker(self) -> bool:
        """Whether the worker is lost and this transport starts the next one."""
        if self._closing or not self._recovery.automatic:
            return False
        lost = self._lost is not None and self.rpc is self._lost
        return lost or self._reconnecting is not None

    async def _send(self, payload: dict) -> dict:
        """Unary, via bare_rpc.RPC.request, without waiting for a recovery."""
        rpc = self._require_rpc()
        with self._session_errors(rpc):
            data = await rpc.request(
                command=0, data=json.dumps(payload).encode("utf-8")
            )
        return _json_or_raise(data)

    async def call(self, payload: dict) -> dict:
        """Unary, via bare_rpc.RPC.request."""
        response = self._recovery.unload_without_worker(payload)
        if response is None:
            await self._ready(payload)
            if payload.get("type") == "closeSession":
                self._recovery.forget_session(payload["sessionId"])
            with self._recovery.track(payload) as completed:
                response = await self._send(self._recovery.with_current_ids(payload))
                completed(response)
        self._track_owner_model(payload, response)
        return response

    async def call_stream(self, payload: dict) -> AsyncIterator[dict]:
        """Server-stream, via bare_rpc.RPC.request_with_response_stream.

        A `watchReadiness` stream does not raise when the worker crashes: it
        yields the runtime as "stopped" and, when the worker is replaced,
        continues on the new one."""
        if payload.get("type") != "watchReadiness":
            async with contextlib.aclosing(self._stream(payload)) as frames:
                async for value in frames:
                    yield value
            return
        last: dict | None = None
        while True:
            try:
                async with contextlib.aclosing(self._stream(payload)) as frames:
                    async for value in frames:
                        last = value
                        yield value
                return
            except WorkerCrashedError as err:
                if last is None:
                    raise
                recoverable = err.recoverable
                last = {
                    **last,
                    "readiness": stopped_readiness(
                        last["readiness"],
                        "runtime-crashed",
                        recoverable=recoverable,
                        error_code=err.code,
                    ),
                }
            yield last
            if not self._recovery.automatic or not recoverable:
                return

    async def _stream(self, payload: dict) -> AsyncGenerator[dict, None]:
        rpc = await self._ready(payload)
        with self._recovery.track(payload) as completed, self._session_errors(rpc):
            stream = await rpc.request_with_response_stream(
                command=0, data=json.dumps(payload).encode("utf-8")
            )
            value: Any = None
            try:
                async for value in _iter_json_lines(stream):
                    self._track_owner_model(payload, value)
                    if isinstance(value, dict) and held_model_change(payload, value):
                        # The reader of a load stops at the frame that ends it.
                        completed(value)
                    yield value
                if isinstance(value, dict):
                    completed(value)
            finally:
                # A reader that stops early destroys the stream, and the
                # worker stops the request. Does nothing once the stream ended.
                stream.destroy()

    async def call_duplex(
        self, payload: dict, up: AsyncIterable[bytes]
    ) -> AsyncIterator[dict]:
        """Duplex, via bare_rpc.RPC.create_bidirectional_stream -- first outgoing
        chunk is the JSON payload, then `up`'s chunks; yields parsed response
        chunks with the same buffer-and-split-on-newline handling as call_stream.

        When `up` raises, both directions are closed so the worker stops
        waiting for input, and the error is raised once the reply has ended."""
        rpc = await self._ready(payload)
        with self._session_errors(rpc):
            outgoing, incoming = await rpc.create_bidirectional_stream(command=0)
            await outgoing.write(json.dumps(payload).encode("utf-8"))

        async def _pump_up() -> None:
            try:
                async for chunk in up:
                    try:
                        await outgoing.write(chunk)
                    except Exception:
                        # The worker stopped reading; its reply says why.
                        return
            except BaseException:
                outgoing.destroy()
                incoming.destroy()
                raise
            await outgoing.end()

        pump_task = asyncio.ensure_future(_pump_up())
        try:
            with self._recovery.track(payload) as completed, self._session_errors(rpc):
                value: Any = None
                async for value in _iter_json_lines(incoming):
                    yield value
                if isinstance(value, dict):
                    completed(value)
        finally:
            # As in call_stream: a reader that stops early stops the request.
            incoming.destroy()
            if not pump_task.done():
                pump_task.cancel()
            try:
                await pump_task
            except asyncio.CancelledError:
                pass
