"""Hand-written bodies for the definitions that cannot be data."""

from __future__ import annotations

import asyncio
import json
import random
import sys
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from pathlib import Path
from typing import Any

from tetherto.qvac_sdk import (
    InferenceCancelledError,
    cancel,
    completion,
    generate_client_request_id,
    logging_stream,
    mint_session_token,
)
from tetherto.qvac_sdk.caller_session import open_session
from tetherto.qvac_sdk.errors import WorkerCrashedError
from tetherto.qvac_sdk.methods import (
    discover_rpc_servers,
    get_last_runtime_exit,
    get_loaded_model_info,
    start_rpc_server,
    stop_rpc_server,
)
from tetherto.qvac_sdk.schemas import (
    DiscoverRpcServersRequest,
    GetLastRuntimeExitRequest,
    GetLoadedModelInfoRequest,
    StartRpcServerRequest,
    StopRpcServerRequest,
)

from .interpreter import _START_ON_WIRE_S, _snake
from .result import StepResult
from .validation import validate

Body = Callable[[Any, dict[str, Any], dict[str, Any]], Awaitable[StepResult]]

#: Mirrors the JS body: four streams against the batch-capable model.
_CONCURRENCY = 4


async def completion_concurrent_overlap(
    resources: Any, params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """Four completions decoded together, proven by the engine's own counter."""
    model_id = await resources.ensure_loaded("llm-batch")

    async def one() -> dict[str, Any]:
        run = completion(
            resources.transport,
            model_id=model_id,
            # The catalog spells params the way the wire does; this client takes keyword
            # arguments. Same translation the step interpreter applies.
            **_snake({k: v for k, v in params.items() if k != "stream"}),
            stream=True,
        )
        start = 0.0
        end = 0.0
        text = ""
        # JS reads `tokenStream`; this client exposes the typed event stream and no
        # token-only view, so the content deltas are filtered out of it. The timings are
        # what the sweep line needs, and a delta arrives when a token does either way.
        async for event in run.events:
            if getattr(event, "type", None) != "contentDelta":
                continue
            now = time.time() * 1000
            if start == 0.0:
                start = now
            end = now
            text += event.text
        stats = await run.stats()
        return {
            "start": start,
            "end": end,
            "text": text,
            "avgConcurrentSeq": getattr(stats, "avg_concurrent_seq", None),
        }

    intervals = await asyncio.gather(*(one() for _ in range(_CONCURRENCY)))

    # Sweep line over the decode intervals: peak number live at once. Ties resolve end-
    # before-start, so touching intervals do not count as overlap.
    events: list[tuple[float, int]] = []
    for item in intervals:
        events.append((item["start"], 1))
        events.append((item["end"], -1))
    events.sort(key=lambda e: (e[0], e[1]))
    live = 0
    peak_overlap = 0
    for _, delta in events:
        live += delta
        peak_overlap = max(peak_overlap, live)

    empty = sum(1 for item in intervals if not item["text"])
    if empty:
        return StepResult.fail(
            f"{empty}/{_CONCURRENCY} concurrent completions produced no output"
        )

    seqs = [item["avgConcurrentSeq"] for item in intervals]
    if not any(isinstance(s, (int, float)) for s in seqs):
        return StepResult.fail(
            "Engine did not report avgConcurrentSeq; cannot prove native concurrency"
        )
    max_seq = max((s for s in seqs if isinstance(s, (int, float))), default=0)
    if max_seq <= 1:
        return StepResult.fail(
            f"Engine avgConcurrentSeq peaked at {max_seq} (<= 1): no multi-sequence "
            f"co-residency was observed. Content-token interval peak was "
            f"{peak_overlap}/{_CONCURRENCY}."
        )

    for item in intervals:
        checked = validate(item["text"], expectation)
        if not checked.passed:
            return StepResult.fail(
                f"Concurrent completion failed expectation: {checked.output}"
            )

    return StepResult.ok(
        f"Concurrent decoding proven: engine avgConcurrentSeq peaked at "
        f"{max_seq:.2f}, client interval peak {peak_overlap}/{_CONCURRENCY}"
    )


def _unique_topic(kind: str) -> str:
    # The contract takes any 1..256 character string, so the shape is free; this is the
    # one the JS executor builds (`rpc-e2e-<kind>-<now>-<random>`), which keeps the two
    # clients' topics recognisable side by side in a worker log.
    return f"rpc-e2e-{kind}-{time.time_ns()}-{random.random()}"


async def _start_server(transport: Any, **fields: Any) -> Any:
    return await start_rpc_server(
        transport, StartRpcServerRequest(type="startRpcServer", **fields)
    )


async def _stop_server(transport: Any, server_id: str) -> None:
    await stop_rpc_server(
        transport, StopRpcServerRequest(type="stopRpcServer", server_id=server_id)
    )


async def _discover(
    transport: Any, topic: str, timeout_ms: int, request_id: str
) -> Any:
    return await discover_rpc_servers(
        transport,
        DiscoverRpcServersRequest(
            type="discoverRpcServers",
            topic=topic,
            timeout_ms=timeout_ms,
            request_id=request_id,
        ),
    )


async def _expect_error(
    work: Awaitable[Any], expectation: dict[str, Any]
) -> StepResult:
    try:
        await work
    except Exception as error:  # noqa: BLE001 - the refusal is the result
        message = str(error)
        if (
            expectation.get("validation") == "throws-error"
            and expectation.get("errorContains", "") in message
        ):
            return StepResult.ok(message)
        return StepResult.fail(message)
    return StepResult.fail("Expected an error")


async def rpc_server_lifecycle(
    resources: Any, _params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """Two loopback servers with distinct ids and endpoints, each stopped."""
    transport = resources.transport
    owned: set[str] = set()
    try:
        first = await _start_server(transport)
        owned.add(first.server_id)
        second = await _start_server(transport)
        owned.add(second.server_id)
        if first.server_id == second.server_id or first.url == second.url:
            return StepResult.fail("Servers share an ID or endpoint")
        for server in (first, second):
            if (
                "runtime" in server.model_dump(by_alias=True)
                or not isinstance(server.rdma_capable, bool)
                or not server.url.startswith("127.0.0.1:")
            ):
                return StepResult.fail(
                    "Unexpected server transport or loopback default"
                )
            await _stop_server(transport, server.server_id)
            owned.discard(server.server_id)
        return validate("distinct IDs; transport reported; stop confirmed", expectation)
    finally:
        await asyncio.gather(*(_stop_server(transport, sid) for sid in owned))


async def rpc_server_empty_discovery(
    resources: Any, _params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """Nothing answers on a topic nobody advertises."""
    found = await _discover(
        resources.transport, _unique_topic("empty"), 100, generate_client_request_id()
    )
    if found.servers:
        return StepResult.fail("Unexpected candidates on unique topic")
    return validate("no candidates", expectation)


async def rpc_server_unknown_stop(
    resources: Any, _params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """Stopping a server this client does not own is refused."""
    return await _expect_error(
        _stop_server(resources.transport, "not-owned"), expectation
    )


async def rpc_server_unsafe_advertisement(
    resources: Any, _params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """A loopback server is never advertised for discovery."""
    return await _expect_error(
        _start_server(
            resources.transport, discovery_topic="must-not-advertise-loopback"
        ),
        expectation,
    )


async def rpc_server_cancel_discovery(
    resources: Any, _params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    """Cancelling one discovery leaves the other to finish, and a late cancel is harmless."""
    transport = resources.transport
    topic = _unique_topic("cancel")
    selected_id = generate_client_request_id()
    other_id = generate_client_request_id()
    selected = asyncio.ensure_future(_discover(transport, topic, 30000, selected_id))
    other = asyncio.ensure_future(_discover(transport, f"{topic}-other", 100, other_id))
    try:
        # Both requests reach the worker before the cancel does.
        await asyncio.sleep(_START_ON_WIRE_S)
        await cancel(transport, request_id=selected_id)
        try:
            await selected
            return StepResult.fail("Expected typed discovery cancellation")
        except InferenceCancelledError:
            # The typed cancellation is what this step came for: swallow it and carry
            # on to the second discovery. Any other error propagates, and a discovery
            # that resolves instead is the failure returned just above.
            pass
        if (await other).servers:
            return StepResult.fail("Unexpected candidates on unique topic")
        await cancel(transport, request_id=other_id)
        return validate(
            "discovery cancelled; other discovery completed; completed cancel harmless",
            expectation,
        )
    finally:
        for request_id in (selected_id, other_id):
            with suppress(Exception):
                await cancel(transport, request_id=request_id)
        await asyncio.gather(selected, other, return_exceptions=True)


#: Seconds a caller process gets to print its next event.
_CALLER_EVENT_TIMEOUT_S = 45.0

#: `python -m qvac_e2e.<module>` resolves the package from this directory.
_RUNNER_ROOT = Path(__file__).resolve().parents[1]


class _Caller:
    """A caller process and the events it prints."""

    def __init__(self, process: asyncio.subprocess.Process) -> None:
        self._process = process

    @classmethod
    async def start(cls, model_id: str, descriptor: str) -> _Caller:
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "qvac_e2e.shared_runtime_caller",
            model_id,
            stdin=asyncio.subprocess.PIPE,
            # This process's stdout is the bridge protocol, so the caller's is read here.
            # Its stderr is inherited and reaches the run log like this process's own.
            stdout=asyncio.subprocess.PIPE,
            cwd=_RUNNER_ROOT,
        )
        caller = cls(process)
        # The descriptor travels on stdin, where no other process can read it.
        await caller.send(descriptor)
        return caller

    async def send(self, line: str) -> None:
        assert self._process.stdin is not None
        self._process.stdin.write(f"{line}\n".encode())
        await self._process.stdin.drain()

    async def next(self, expected: str) -> dict[str, Any]:
        """The next event the caller prints, which must be `expected`."""
        assert self._process.stdout is not None
        who = f"caller process {self._process.pid}"
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _CALLER_EVENT_TIMEOUT_S
        while True:
            try:
                line = await asyncio.wait_for(
                    self._process.stdout.readline(), deadline - loop.time()
                )
            except asyncio.TimeoutError:
                line = b""
            if not line:
                raise RuntimeError(f'{who} reported no "{expected}" event')
            try:
                event = json.loads(line)
            except ValueError:
                # Not one of the caller's own lines.
                continue
            if not isinstance(event, dict):
                continue
            if event.get("event") != expected:
                raise RuntimeError(
                    f'{who} reported {json.dumps(event)} instead of "{expected}"'
                )
            return event

    async def stop(self) -> None:
        if self._process.returncode is None:
            with suppress(ProcessLookupError):
                self._process.kill()
        await self._process.wait()


async def _lease_count(transport: Any, model_id: str) -> Any:
    response = await get_loaded_model_info(
        transport,
        GetLoadedModelInfoRequest.model_validate(
            {"type": "getLoadedModelInfo", "modelId": model_id}
        ),
    )
    return response.info.lease_count


async def shared_runtime_two_callers(
    resources: Any, params: dict[str, Any], _expectation: dict[str, Any]
) -> StepResult:
    """The owner loads one model. Two other processes connect with a token each: one may
    run completions and does so on the owner's model; the other has an empty grant and is
    refused."""
    transport = resources.transport
    model_id = await resources.ensure_loaded("llm")
    leases_before = await _lease_count(transport, model_id)
    callers: list[_Caller] = []

    try:
        allowed_access = await mint_session_token(
            transport, grant=["completion/completionStream"], name="e2e-allowed"
        )
        refused_access = await mint_session_token(
            transport, grant=[], name="e2e-refused"
        )
        if allowed_access["runtimeId"] != refused_access["runtimeId"]:
            return StepResult.fail("the two tokens name different runtimes")

        allowed = await _Caller.start(model_id, allowed_access["descriptor"])
        callers.append(allowed)
        refused = await _Caller.start(model_id, refused_access["descriptor"])
        callers.append(refused)

        allowed_connected = await allowed.next("connected")
        refused_connected = await refused.next("connected")
        if (
            allowed_connected.get("sessionId") != allowed_access["sessionId"]
            or refused_connected.get("sessionId") != refused_access["sessionId"]
        ):
            return StepResult.fail(
                "a caller did not get the session of its token: "
                f"{json.dumps(allowed_connected)} / {json.dumps(refused_connected)}"
            )

        # Both callers are connected at the same time when the calls are made.
        await allowed.send(json.dumps({"prompt": params["prompt"]}))
        await refused.send(json.dumps({"prompt": params["prompt"]}))
        answer = await allowed.next("completion")
        refusal = await refused.next("completion")

        text = answer.get("text")
        if (
            not isinstance(text, str)
            or params["expectedAnswerContains"] not in text.upper()
        ):
            return StepResult.fail(
                "the granted caller did not get an answer from the owner's model: "
                f"{json.dumps(answer)}"
            )
        refusal_error = refusal.get("error") or {}
        if (
            refusal_error.get("className") != "CapabilityNotGrantedError"
            or refusal_error.get("required") != "completion/completionStream"
        ):
            return StepResult.fail(
                f"the caller with an empty grant was not refused: {json.dumps(refusal)}"
            )

        await allowed.send("CLOSE")
        await refused.send("CLOSE")
        await allowed.next("closed")
        await refused.next("closed")

        # A used token opens nothing: the runtime answers a second connection with a
        # refusal.
        reused = await _Caller.start(model_id, allowed_access["descriptor"])
        callers.append(reused)
        failure = (await reused.next("failed")).get("error") or {}
        if failure.get("className") != "SessionTokenRejectedError":
            return StepResult.fail(
                f"a used token was not refused: {json.dumps(failure)}"
            )

        leases_after = await _lease_count(transport, model_id)
        if leases_after != leases_before:
            return StepResult.fail(
                f"the callers changed the model's leases: {leases_before} -> {leases_after}"
            )

        return StepResult.ok(
            f"two processes connected to runtime {allowed_access['runtimeId']}; the "
            "granted one completed on the owner's model, the other was refused with "
            "CapabilityNotGrantedError"
        )
    finally:
        for caller in callers:
            await caller.stop()


def _end_own_worker(resources: Any) -> None:
    """Kills the worker process this client started, without warning, as a
    crash does."""
    ipc = resources.transport.ipc
    if ipc is None:
        raise RuntimeError("the client has no running worker to end")
    # The IPC holds the only handle on the worker process: bare-stow-host
    # starts it and keeps the sidecar's kill as `_kill`.
    ipc._kill()


async def _loss_reported(caller: _Caller, runtime_id: str) -> StepResult | None:
    """None when the caller's watch and its next call both report the loss of
    `runtime_id`."""
    stopped = await caller.next("stopped")
    if (
        stopped.get("reason") != "runtime-disconnected"
        or stopped.get("recoverable") is not False
        or stopped.get("runtimeId") != runtime_id
    ):
        return StepResult.fail(
            f"the caller's readiness watch ended with {json.dumps(stopped)}, expected "
            f"a runtime {runtime_id} that stopped with reason runtime-disconnected "
            "and is not recoverable"
        )
    await caller.send(json.dumps({"heartbeat": True}))
    lost = (await caller.next("heartbeat")).get("error") or {}
    if (
        lost.get("className") != "SessionInvalidatedError"
        or lost.get("reason") != "disconnected"
    ):
        return StepResult.fail(
            f"a call on the lost session was not refused as disconnected: {json.dumps(lost)}"
        )
    return None


async def shared_runtime_replaced(
    resources: Any, _params: dict[str, Any], _expectation: dict[str, Any]
) -> StepResult:
    """A caller is connected when the owner's worker ends. Its watch and its next
    call report the loss. The owner starts a replacement, which refuses a
    descriptor of the first runtime and accepts one minted on itself, from the same
    caller process."""
    callers: list[_Caller] = []
    try:
        first = await mint_session_token(
            resources.transport, grant=[], name="e2e-first-runtime"
        )
        unused = await mint_session_token(
            resources.transport, grant=[], name="e2e-first-runtime-unused"
        )

        caller = await _Caller.start("none", first["descriptor"])
        callers.append(caller)
        connected = await caller.next("connected")
        if connected.get("runtimeId") != first["runtimeId"]:
            return StepResult.fail(
                f"the caller's session names runtime {connected.get('runtimeId')}, "
                f"the owner's token {first['runtimeId']}"
            )
        await caller.send(json.dumps({"watch": True}))
        await caller.next("watching")

        _end_own_worker(resources)
        try:
            loss_failure = await _loss_reported(caller, first["runtimeId"])
        except Exception as error:  # noqa: BLE001 - reported after the restart
            loss_failure = StepResult.fail(str(error))
        # The replacement starts after a failed check too, so later tests get a
        # live worker. Every model the owner had loaded went with the first one.
        await resources.restart()
        if loss_failure is not None:
            return loss_failure

        second = await mint_session_token(
            resources.transport, grant=[], name="e2e-second-runtime"
        )
        if second["runtimeId"] == first["runtimeId"]:
            return StepResult.fail(
                f"the replacement kept runtime id {first['runtimeId']}"
            )

        await caller.send(json.dumps({"connect": unused["descriptor"]}))
        stale = (await caller.next("connectFailed")).get("error") or {}
        stale_class = stale.get("className")
        if stale_class not in (
            "EndpointConnectFailedError",
            "SessionTokenRejectedError",
        ):
            return StepResult.fail(
                "an unused descriptor of the first runtime was not refused: "
                f"{json.dumps(stale)}"
            )

        await caller.send(json.dumps({"connect": second["descriptor"]}))
        reconnected = await caller.next("connected")
        if (
            reconnected.get("runtimeId") != second["runtimeId"]
            or reconnected.get("sessionId") != second["sessionId"]
        ):
            return StepResult.fail(
                "the caller did not get the session of the replacement's token: "
                f"{json.dumps(reconnected)}"
            )
        await caller.send(json.dumps({"heartbeat": True}))
        answered = await caller.next("heartbeat")
        if "error" in answered:
            return StepResult.fail(
                f"a call on the replacement failed: {json.dumps(answered['error'])}"
            )

        await caller.send("CLOSE")
        await caller.next("closed")

        return StepResult.ok(
            f"the caller lost runtime {first['runtimeId']} with reason "
            f"runtime-disconnected, was refused with {stale_class} for a descriptor "
            f"of that runtime, and connected to its replacement {second['runtimeId']} "
            "with a new one"
        )
    finally:
        for caller in callers:
            await caller.stop()


#: Seconds the replacement gets to start and load every model again.
_RESTORE_TIMEOUT_S = 60.0


async def _until(
    watch: AsyncIterator[Any], reached: Callable[[Any], bool], what: str
) -> Any:
    """The first state of the watch for which `reached` is true."""

    async def next_match() -> Any:
        async for state in watch:
            if reached(state):
                return state
        raise RuntimeError(f"the readiness watch ended before {what}")

    try:
        return await asyncio.wait_for(next_match(), _RESTORE_TIMEOUT_S)
    except asyncio.TimeoutError:
        raise RuntimeError(f"no {what} within {_RESTORE_TIMEOUT_S}s") from None


async def worker_crash_recovers(
    resources: Any, params: dict[str, Any], _expectation: dict[str, Any]
) -> StepResult:
    """The worker ends while a model is loaded and a stream, a session and its
    readiness watch are open. The stream fails with WorkerCrashedError. The model, the
    session and the watch continue on the worker that replaces it."""
    transport = resources.transport
    model_id = await resources.ensure_loaded("llm")
    session = await open_session(transport, "e2e-worker-crash")
    watch = session.watch_readiness()
    logs = asyncio.ensure_future(anext(logging_stream(transport, "e2e-worker-crash")))
    try:
        first = await _until(watch, lambda _state: True, "first state")
        runtime_id = first.runtime.runtime_id
        # The worker has opened the stream once it answers a later request.
        await session.transport.call({"type": "heartbeat"})

        _end_own_worker(resources)

        try:
            await asyncio.wait_for(logs, _RESTORE_TIMEOUT_S)
            return StepResult.fail("the open stream did not report the crash")
        except WorkerCrashedError as error:
            if not error.recoverable:
                return StepResult.fail("the crash was not reported as recoverable")

        stopped = await _until(
            watch, lambda state: state.runtime.state.value == "stopped", "stopped state"
        )
        reason = stopped.runtime.reason
        if (
            stopped.runtime.runtime_id != runtime_id
            or reason is None
            or reason.value != "runtime-crashed"
        ):
            return StepResult.fail(
                f"the readiness watch reported {stopped.runtime!r}, expected runtime "
                f"{runtime_id} stopped with reason runtime-crashed"
            )
        restored = await _until(
            watch,
            lambda state: (
                state.runtime.runtime_id != runtime_id
                and any(
                    model.model_id == model_id and model.state.value == "ready"
                    for model in state.models
                )
            ),
            "ready model on the replacement",
        )

        await session.transport.call({"type": "heartbeat"})
        run = completion(
            transport,
            model_id=model_id,
            history=[{"role": "user", "content": params["prompt"]}],
            generation_params=params["generationParams"],
        )
        text = await run.text()
        if params["expectedAnswerContains"] not in text.upper():
            return StepResult.fail(
                f"the model did not answer after the crash: {text!r}"
            )

        response = await get_last_runtime_exit(
            transport,
            GetLastRuntimeExitRequest.model_validate({"type": "getLastRuntimeExit"}),
        )
        last_exit = response.exit
        if (
            last_exit is None
            or last_exit.reason.value != params["exitReason"]
            or model_id not in [model.model_id for model in last_exit.models]
        ):
            return StepResult.fail(
                f"the last exit is {last_exit!r}, expected reason "
                f"{params['exitReason']} and model {model_id}"
            )

        return StepResult.ok(
            f"runtime {restored.runtime.runtime_id} replaced {runtime_id} with model "
            f"{model_id} and session {session.session_id}"
        )
    finally:
        logs.cancel()
        await watch.aclose()  # type: ignore[attr-defined]
        with suppress(Exception):
            await session.close()


#: testId -> the body that runs it on this client.
IMPERATIVE: dict[str, Body] = {
    "completion-concurrent-overlap": completion_concurrent_overlap,
    "rpc-server-lifecycle": rpc_server_lifecycle,
    "rpc-server-empty-discovery": rpc_server_empty_discovery,
    "rpc-server-unknown-stop": rpc_server_unknown_stop,
    "rpc-server-unsafe-advertisement": rpc_server_unsafe_advertisement,
    "rpc-server-cancel-discovery": rpc_server_cancel_discovery,
    "shared-runtime-two-callers": shared_runtime_two_callers,
    "shared-runtime-replaced": shared_runtime_replaced,
    "worker-crash-memory-kill": worker_crash_recovers,
}
