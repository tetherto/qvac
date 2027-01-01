"""Real workers, killed. The models are files the worker's plugin "loads", so
no native addon runs. The worker is the one the JS client's recovery tests use.
"""

from __future__ import annotations

import asyncio
import os
import signal
import sys
from collections.abc import Awaitable
from pathlib import Path
from typing import Any

import pytest

from tetherto.qvac_sdk import Client, load_model, unload_model
from tetherto.qvac_sdk._transport import Transport
from tetherto.qvac_sdk.errors import (
    CapabilityNotGrantedError,
    ModelHandleInvalidatedError,
    SessionInvalidatedError,
    WorkerCrashedError,
    WorkerShutdownError,
)

WORKER = Path(__file__).parents[2] / "sdk" / "test" / "fixtures" / "recovery-worker.mjs"

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        sys.platform == "win32", reason="the worker ends itself with a POSIX signal"
    ),
]


class _Runtime:
    def __init__(self, home: Path) -> None:
        self._home = home
        self._files = 0

    def client(self, config: dict[str, Any] | None = None) -> Client:
        return Client(worker_path=str(WORKER), home_dir=str(self._home), config=config)

    def model_file(self) -> Path:
        self._files += 1
        file = self._home / f"model-{self._files}.bin"
        file.write_text("weights")
        return file


@pytest.fixture
def runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> _Runtime:
    for name in ("QVAC_WORKER_PATH", "QVAC_SDK_DIR", "QVAC_HOME_DIR"):
        monkeypatch.delenv(name, raising=False)
    return _Runtime(tmp_path)


async def _load(transport: Transport, file: Path) -> str:
    return await _soon(
        load_model(
            transport, model_src=str(file), model_type="crashable", model_config={}
        )
    )


async def _invoke(transport: Transport, model_id: str, handler: str) -> Any:
    reply = await _soon(
        transport.call(
            {
                "type": "pluginInvoke",
                "modelId": model_id,
                "handler": handler,
                "params": {},
            }
        )
    )
    return reply["result"]["value"]


async def _soon(call: Awaitable[Any]) -> Any:
    return await asyncio.wait_for(call, timeout=20)


async def _die(transport: Transport, model_id: str) -> WorkerCrashedError:
    with pytest.raises(WorkerCrashedError) as raised:
        await _invoke(transport, model_id, "die")
    return raised.value


async def test_a_killed_worker_is_replaced_with_its_models_and_sessions(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        owned = await _load(client.transport, runtime.model_file())
        session = await client.open_session("kept", grant=["runtime/loadModel"])
        held = await _load(session.transport, runtime.model_file())
        before = await _invoke(client.transport, owned, "pid")

        in_flight = asyncio.ensure_future(_invoke(client.transport, owned, "hang"))
        await asyncio.sleep(0.2)
        os.kill(before, signal.SIGSEGV)
        with pytest.raises(WorkerCrashedError) as raised:
            await in_flight
        assert raised.value.signal == "SIGSEGV"

        assert await _invoke(client.transport, owned, "pid") != before
        usage = await _soon(client.transport.call({"type": "getSessionUsage"}))
        restored = next(
            entry
            for entry in usage["sessions"]
            if entry.get("sessionId") == session.session_id
        )
        assert [model["modelId"] for model in restored["models"]] == [held]
        with pytest.raises(CapabilityNotGrantedError):
            await _soon(
                session.transport.call({"type": "downloadAsset", "assetSrc": "/none"})
            )

        reply = await _soon(client.transport.call({"type": "getLastRuntimeExit"}))
        assert reply["exit"]["reason"] == "crashed"
        busy = {m["modelId"]: m["busy"] for m in reply["exit"]["models"]}
        assert busy == {owned: True, held: False}


async def test_a_readiness_watch_continues_on_the_replacement(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        session = await client.open_session()
        model_id = await _load(session.transport, runtime.model_file())
        watch = session.watch_readiness()
        first = await _soon(anext(watch))
        await _die(session.transport, model_id)

        stopped = await _soon(anext(watch))
        while stopped.runtime.state.value != "stopped":
            stopped = await _soon(anext(watch))
        assert stopped.runtime.runtime_id == first.runtime.runtime_id
        assert stopped.runtime.reason is not None
        assert stopped.runtime.reason.value == "runtime-crashed"

        state = await _soon(anext(watch))
        assert state.runtime.runtime_id != first.runtime.runtime_id
        while [model.state.value for model in state.models] != ["ready"]:
            state = await _soon(anext(watch))
        await watch.aclose()  # type: ignore[attr-defined]


async def test_a_model_that_keeps_crashing_the_worker_is_set_aside(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        bad_file = runtime.model_file()
        bad = await _load(client.transport, bad_file)
        good = await _load(client.transport, runtime.model_file())
        bad_file.write_text("crash")

        await _die(client.transport, bad)
        # First, as it waits for the crash of the load. A call to the other model
        # could be in flight then.
        with pytest.raises(ModelHandleInvalidatedError):
            await _invoke(client.transport, bad, "pid")
        assert await _invoke(client.transport, good, "pid")

        bad_file.write_text("weights")
        assert await _load(client.transport, bad_file) == bad
        assert await _invoke(client.transport, bad, "pid"), "an explicit load works"


async def test_recovery_stops_after_three_losses_with_no_completed_request(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        ids = [await _load(client.transport, runtime.model_file()) for _ in range(3)]
        session = await client.open_session()
        assert (await _die(client.transport, ids[0])).recoverable
        assert (await _die(client.transport, ids[1])).recoverable
        assert not (await _die(client.transport, ids[2])).recoverable
        with pytest.raises(ModelHandleInvalidatedError):
            await _invoke(client.transport, ids[0], "pid")
        with pytest.raises(SessionInvalidatedError):
            await session.transport.call({"type": "heartbeat"})

        again = await _load(client.transport, runtime.model_file())
        assert await _invoke(client.transport, again, "pid"), "a load starts over"


async def test_a_model_unloaded_during_recovery_does_not_come_back(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        kept = await _load(client.transport, runtime.model_file())
        dropped = await _load(client.transport, runtime.model_file())
        await _die(client.transport, kept)
        await _soon(unload_model(client.transport, dropped))
        await _invoke(client.transport, kept, "pid")
        reply = await _soon(client.transport.call({"type": "getReadiness"}))
        ready = [m for m in reply["readiness"]["models"] if m["state"] == "ready"]
        assert [model["modelId"] for model in ready] == [kept]


async def test_a_worker_that_ctrl_c_stopped_is_not_replaced(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        model_id = await _load(client.transport, runtime.model_file())
        pid = await _invoke(client.transport, model_id, "pid")
        in_flight = asyncio.ensure_future(_invoke(client.transport, model_id, "hang"))
        await asyncio.sleep(0.2)
        os.kill(pid, signal.SIGINT)
        with pytest.raises(WorkerCrashedError) as raised:
            await in_flight
        assert not raised.value.recoverable
        with pytest.raises(ModelHandleInvalidatedError):
            await _invoke(client.transport, model_id, "pid")

        again = await _load(client.transport, runtime.model_file())
        assert await _invoke(client.transport, again, "pid"), "a load starts over"


async def test_close_during_recovery_ends_it(runtime: _Runtime) -> None:
    client = runtime.client()
    await client.connect()
    model_id = await _load(client.transport, runtime.model_file())
    await _die(client.transport, model_id)
    waiting = asyncio.ensure_future(_invoke(client.transport, model_id, "pid"))
    await asyncio.sleep(0)
    await _soon(client.close())
    with pytest.raises(WorkerShutdownError):
        await waiting


async def test_calls_made_together_after_a_loss_share_one_new_worker(
    runtime: _Runtime,
) -> None:
    async with runtime.client() as client:
        model_id = await _load(client.transport, runtime.model_file())
        pid = await _invoke(client.transport, model_id, "pid")
        await _soon(unload_model(client.transport, model_id))
        lost = asyncio.Event()
        client.transport.on_worker_lost(lost.set)
        os.kill(pid, signal.SIGKILL)
        await _soon(lost.wait())

        replies = await asyncio.gather(
            *(_soon(client.transport.call({"type": "getReadiness"})) for _ in range(3))
        )
        assert len({r["readiness"]["runtime"]["runtimeId"] for r in replies}) == 1


async def test_manual_recovery_leaves_models_and_sessions_ended(
    runtime: _Runtime,
) -> None:
    async with runtime.client({"recovery": "manual"}) as client:
        model_id = await _load(client.transport, runtime.model_file())
        session = await client.open_session()
        await _die(client.transport, model_id)
        with pytest.raises(ModelHandleInvalidatedError):
            await _invoke(client.transport, model_id, "pid")
        with pytest.raises(SessionInvalidatedError):
            await session.transport.call({"type": "heartbeat"})
