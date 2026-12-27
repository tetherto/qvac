"""Child process started by the shared-runtime bodies. It connects to the
runtime of the process that started it and owns no runtime itself.

argv: <modelId>
stdin, first line: the session descriptor.
stdin, later line: "CLOSE", or a JSON object:
    {"prompt": string}    runs a completion
    {"watch": true}       opens a readiness watch on the session
    {"heartbeat": true}   makes one call on the session
    {"connect": string}   connects again with that descriptor; later lines use
                          the new session
stdout: one JSON object per line: {"event": "connected" | "completion" |
    "watching" | "stopped" | "heartbeat" | "connectFailed" | "closed" |
    "failed"}.

RUN: python -m qvac_e2e.shared_runtime_caller <modelId>   (started by the body)
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from typing import Any

from tetherto.qvac_sdk import (
    CapabilityNotGrantedError,
    Session,
    SessionInvalidatedError,
    completion,
    connect_session,
)
from tetherto.qvac_sdk.methods import heartbeat
from tetherto.qvac_sdk.schemas import HeartbeatRequest


def _emit(event: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def _describe(error: BaseException) -> dict[str, Any]:
    described: dict[str, Any] = {
        "className": type(error).__name__,
        "message": str(error),
    }
    if isinstance(error, CapabilityNotGrantedError):
        described["required"] = error.required
    if isinstance(error, SessionInvalidatedError):
        described["reason"] = error.reason
    return described


async def _next_line() -> str | None:
    """The next line of stdin, or None at its end.

    Read in a thread, one line per call, so no thread is left reading when the
    process exits. Bytes, not `sys.stdin`: the text wrapper decodes with the
    locale's encoding, which is not UTF-8 on a Windows runner.
    """
    line = await asyncio.get_running_loop().run_in_executor(
        None, sys.stdin.buffer.readline
    )
    return line.decode("utf-8").strip() if line else None


async def _complete(session: Session, model_id: str, prompt: str) -> None:
    try:
        run = completion(
            session.transport,
            model_id=model_id,
            history=[
                {
                    "role": "system",
                    "content": "You are a helpful assistant. Answer briefly.",
                },
                {"role": "user", "content": prompt},
            ],
            stream=True,
            generation_params={"predict": 24},
        )
        _emit({"event": "completion", "text": await run.text()})
    except Exception as error:  # noqa: BLE001 - the refusal is the result
        _emit({"event": "completion", "error": _describe(error)})


async def _watch(session: Session) -> None:
    """Reports the first state, then the one the watch ends with."""
    watching = False
    try:
        async for readiness in session.watch_readiness():
            runtime = readiness.runtime
            if not watching:
                watching = True
                _emit({"event": "watching", "runtimeId": runtime.runtime_id})
            elif runtime.state.value == "stopped":
                _emit(
                    {
                        "event": "stopped",
                        "runtimeId": runtime.runtime_id,
                        "reason": runtime.reason.value if runtime.reason else None,
                        "recoverable": runtime.recoverable,
                    }
                )
    except Exception as error:  # noqa: BLE001 - reported to the body
        _emit({"event": "stopped", "error": _describe(error)})


async def _heartbeat(session: Session) -> None:
    try:
        await heartbeat(session.transport, HeartbeatRequest(type="heartbeat"))
        _emit({"event": "heartbeat"})
    except Exception as error:  # noqa: BLE001 - the refusal is the result
        _emit({"event": "heartbeat", "error": _describe(error)})


async def _connect(descriptor: str) -> Session:
    session = await connect_session(descriptor, client=f"e2e-caller-{os.getpid()}")
    _emit(
        {
            "event": "connected",
            "sessionId": session.session_id,
            "grant": list(session.grant or ()),
            "runtimeId": session.runtime_id,
        }
    )
    return session


async def main(model_id: str) -> int:
    session = await _connect(await _next_line() or "")
    # The event loop keeps only weak references to tasks.
    watches: set[asyncio.Task[None]] = set()

    while (line := await _next_line()) is not None:
        if line == "CLOSE":
            await session.close()
            _emit({"event": "closed"})
            break
        command = json.loads(line)
        if "connect" in command:
            try:
                session = await _connect(command["connect"])
            except Exception as error:  # noqa: BLE001 - the refusal is the result
                _emit({"event": "connectFailed", "error": _describe(error)})
        elif command.get("watch"):
            watches.add(asyncio.ensure_future(_watch(session)))
        elif command.get("heartbeat"):
            await _heartbeat(session)
        else:
            await _complete(session, model_id, command["prompt"])
    return 0


def _run() -> int:
    try:
        return asyncio.run(main(sys.argv[1]))
    except Exception as error:  # noqa: BLE001 - reported to the body
        _emit({"event": "failed", "error": _describe(error)})
        return 2


if __name__ == "__main__":
    sys.exit(_run())
