"""Client logging parity: per-model log fan-in and the all-logs firehose.

Ports the JS SDK's `client/logging-stream-registry.ts`,
`client/api/logging-stream.ts`, and `client/api/subscribe-logs.ts`. Worker
logs arrive over the `loggingStream` server-stream; this module pumps them in
background asyncio tasks and dispatches to a caller-supplied logger --
anything with `error/warning/info/debug` methods, i.e. a stdlib
`logging.Logger` works directly (the JS `warn` level maps to `warning`).

The registry is module-global keyed by caller and model id, same as the JS
client's `activeStreams` map: a session's logger streams through the session's
transport, so the worker ends the stream when the session closes, and callers
sharing a model keep their own streams.

Intentional divergence: the JS SDK's top-level `getLogger` facade (a bespoke
`Logger` with levels, transports, and a namespace cache) is deliberately not
ported. Python uses the standard library `logging` module instead -- a
`logging.Handler` is the `LogTransport` equivalent -- which is why the dispatch
above targets any stdlib-`Logger`-shaped object. The log-stream surface
(`logging_stream`, `subscribe_server_logs`, `SDK_LOG_ID`, `SDK_ALL_LOG_ID`) is
the part that has no stdlib equivalent, so that is what this module provides.
"""

from __future__ import annotations

import asyncio
import logging as _stdlib_logging
from collections.abc import AsyncIterator, Callable
from typing import Any

from ._generated import methods as _methods
from ._generated.log_ids import SDK_ALL_LOG_ID, SDK_LOG_ID
from ._transport import Transport
from .errors import WorkerCrashedError
from .schemas import LoggingStreamRequest, LoggingStreamResponse

_logger = _stdlib_logging.getLogger("qvac")

_active_streams: dict[tuple[str | None, str], asyncio.Task[None]] = {}


def _stream_key(transport: Any, model_id: str) -> tuple[str | None, str]:
    # A session transport carries its session id; the owner's carries none.
    return (getattr(transport, "session_id", None), model_id)


def logging_stream(
    transport: Transport, id: str
) -> AsyncIterator[LoggingStreamResponse]:
    """Open a logging stream for `id` -- a model id, `SDK_LOG_ID` for SDK
    server logs, or `SDK_ALL_LOG_ID` for every log. Mirrors JS's
    `loggingStream()`."""
    request = LoggingStreamRequest.model_validate({"type": "loggingStream", "id": id})
    return _methods.logging_stream(transport, request)


async def _continued_logs(
    transport: Transport, id: str, model_id: str | None = None
) -> AsyncIterator[LoggingStreamResponse]:
    """The logs of `id`, going on after a crash on the worker that replaces the
    lost one, once that has loaded `model_id` again."""
    while True:
        try:
            async for log in logging_stream(transport, id):
                yield log
            return
        except WorkerCrashedError:
            restored = getattr(transport, "model_restored", None)
            if restored is None or not await restored(model_id):
                raise


def _dispatch(log: LoggingStreamResponse, target: Any) -> None:
    prefix = f"[{log.namespace}]"
    level = log.level.value
    if level == "error":
        target.error("%s %s", prefix, log.message)
    elif level == "warn":
        target.warning("%s %s", prefix, log.message)
    elif level == "debug":
        target.debug("%s %s", prefix, log.message)
    else:  # info and anything unrecognized, matching the JS default arm
        target.info("%s %s", prefix, log.message)


def start_logging_stream_for_model(
    transport: Transport, model_id: str, model_logger: Any
) -> None:
    """Start pumping the model's worker logs into `model_logger` in a
    background task. A second start by the same caller for the same model id
    warns and no-ops, matching JS."""
    key = _stream_key(transport, model_id)
    if key in _active_streams:
        _logger.warning("Logging stream already active for model %s", model_id)
        return

    async def pump() -> None:
        try:
            async for log in _continued_logs(transport, model_id, model_id):
                _dispatch(log, model_logger)
        except asyncio.CancelledError:
            raise
        except Exception:
            _logger.exception("Logging stream error for model %s", model_id)
        finally:
            if _active_streams.get(key) is task:
                _active_streams.pop(key, None)

    task = asyncio.get_running_loop().create_task(pump())
    _active_streams[key] = task


def stop_logging_stream_for_model(model_id: str, transport: Any = None) -> None:
    """Stop the log pump the caller behind `transport` (the owner when None)
    opened for the model; closing the iterator ends the server-side
    generator, same as JS's `streamIterator.return()`."""
    task = _active_streams.pop(_stream_key(transport, model_id), None)
    if task is not None:
        task.cancel()
        _logger.debug("Stopped logging stream for model %s", model_id)


def has_active_stream_for_model(model_id: str, transport: Any = None) -> bool:
    return _stream_key(transport, model_id) in _active_streams


def subscribe_server_logs(
    transport: Transport, handler: Callable[[LoggingStreamResponse], None]
) -> Callable[[], None]:
    """Subscribe to every server-side log through the reserved
    `SDK_ALL_LOG_ID` fan-in stream: SDK server logs and per-model addon logs
    for all loaded models. Each log keeps its origin in `log.id`.
    Returns an unsubscribe function. Mirrors JS's `subscribeServerLogs()`."""

    async def pump() -> None:
        try:
            async for log in _continued_logs(transport, SDK_ALL_LOG_ID):
                handler(log)
        except asyncio.CancelledError:
            raise
        except Exception:
            _logger.exception("Server log stream error")

    task = asyncio.get_running_loop().create_task(pump())

    def unsubscribe() -> None:
        task.cancel()

    return unsubscribe


__all__ = [
    "SDK_LOG_ID",
    "SDK_ALL_LOG_ID",
    "logging_stream",
    "start_logging_stream_for_model",
    "stop_logging_stream_for_model",
    "has_active_stream_for_model",
    "subscribe_server_logs",
]
