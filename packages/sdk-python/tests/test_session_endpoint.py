"""The caller side of the runtime endpoint: the token keys, proofs and
descriptor against the fixed values of the inference protocol test
(packages/inference/test/endpoint-protocol.test.ts), connect failures, and a
connection to a real runtime when the inference test build is present."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import tempfile
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any

import pytest

from tetherto.qvac_sdk import session_endpoint as ep
from tetherto.qvac_sdk.caller_session import Session
from tetherto.qvac_sdk.errors import (
    CapabilityNotGrantedError,
    EndpointConnectFailedError,
    EndpointConnectionLostError,
    EndpointProtocolIncompatibleError,
    OwnerOnlyError,
    SessionInvalidatedError,
    SessionLimitExceededError,
    SessionTokenRejectedError,
    reconstruct_error,
)

TOKEN = bytes(range(32))
ADDRESS = "/tmp/qe/4321.éabc"
CALLER_NONCE = "aa" * 32
RUNTIME_NONCE = "bb" * 32
DESCRIPTOR = (
    "qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a96162"
    "63222c22746f6b656e223a22303030313032303330343035303630373038303930613062"
    "30633064306530663130313131323133313431353136313731383139316131623163316431"
    "653166222c2272756e74696d654964223a2230313233343536373839616263646566227d"
)


def test_the_token_id_the_key_and_both_proofs_keep_their_values():
    token_id, key = ep.derive_token_keys(TOKEN)
    assert token_id.hex() == (
        "a1b566e63486fb2ac0c20758c3b1d9ea117cc6327d2a84994caabe09e0b31b83"
    )
    assert key.hex() == (
        "d97a61d94b28d969211cde5dfe3b7989837b507f8fbad00f3541220a0e758a1f"
    )
    assert ep.compute_proof(key, "runtime", ADDRESS, CALLER_NONCE, RUNTIME_NONCE) == (
        "b0fc1b3a7db2fc0bf4159db1cd51420cf85e4ffe024120e4d776841230ab19a9"
    )
    assert ep.compute_proof(key, "caller", ADDRESS, CALLER_NONCE, RUNTIME_NONCE) == (
        "3efe10348ee3b9e68e56ac6627ea2e6e7e651341ee6f4c55da2ac8768481aa4c"
    )


def test_the_descriptor_of_the_inference_test_parses():
    assert ep.parse_session_descriptor(f"  {DESCRIPTOR}\n") == ep.SessionDescriptor(
        ADDRESS, TOKEN, "0123456789abcdef"
    )


@pytest.mark.parametrize(
    ("text", "offered"),
    [
        ("", "unknown"),
        ("not a descriptor", "unknown"),
        (DESCRIPTOR.replace("qvac-session-1:", "qvac-session-2:"), "2"),
        (f"qvac-session-{TOKEN.hex()}:00", "unknown"),
        ("qvac-session-1:zz", "unreadable"),
        (f"qvac-session-1:{TOKEN.hex()}", "unreadable"),
        # JSON cut off after the token: the parse error's text quotes it.
        (
            "qvac-session-1:"
            + f'{{"address":"/a","token":"{TOKEN.hex()}"'.encode().hex(),
            "unreadable",
        ),
    ],
)
def test_text_that_is_not_a_descriptor_is_refused_without_echoing_it(
    text: str, offered: str
):
    with pytest.raises(EndpointProtocolIncompatibleError) as info:
        ep.parse_session_descriptor(text)
    assert info.value.offered == offered
    shown = f"{info.value} {info.value!r}"
    assert TOKEN.hex() not in shown
    assert info.value.__cause__ is None
    assert info.value.__context__ is None


class _Answering:
    """A connection whose other end answers every request with `reply`."""

    def __init__(self, reply: bytes) -> None:
        self.reply = reply

    async def request(self, command: int, data: bytes) -> bytes:
        return self.reply


@pytest.mark.parametrize(
    "reply",
    [b"not json", b"\xff\xfe", b"null", b"[]", b'"text"', b'{"type":"other"}'],
)
async def test_an_unreadable_handshake_reply_fails_with_the_protocol_error(
    reply: bytes,
):
    descriptor = ep.parse_session_descriptor(DESCRIPTOR)
    with pytest.raises(EndpointProtocolIncompatibleError) as info:
        await ep.handshake_as_caller(_Answering(reply), descriptor, None)  # type: ignore[arg-type]
    assert info.value.offered == "unreadable"


@pytest.fixture
def socket_path() -> Iterator[str]:
    # pytest's tmp_path is longer than the 104 bytes macOS gives a socket path.
    with tempfile.TemporaryDirectory(prefix="qvac-ep-") as directory:
        yield os.path.join(directory, "s")


def _descriptor(address: str) -> str:
    body = json.dumps(
        {"address": address, "token": TOKEN.hex(), "runtimeId": "r1"},
        separators=(",", ":"),
    )
    return f"qvac-session-1:{body.encode('utf-8').hex()}"


async def test_an_address_nothing_listens_on_fails_the_connect(socket_path: str):
    with pytest.raises(EndpointConnectFailedError) as info:
        await asyncio.wait_for(ep.connect_session(_descriptor(socket_path)), 5)
    assert info.value.reason == "unreachable"
    assert info.value.recoverable is False


async def test_a_runtime_that_does_not_answer_fails_at_the_time_limit(
    socket_path: str,
):
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")
    accepted: list[asyncio.StreamWriter] = []

    async def silent(_reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        accepted.append(writer)

    server = await asyncio.start_unix_server(silent, socket_path)
    try:
        with pytest.raises(EndpointConnectFailedError) as info:
            await asyncio.wait_for(
                ep.connect_session(_descriptor(socket_path), timeout=0.2), 5
            )
        assert info.value.reason == "timeout"
        assert info.value.recoverable is True
    finally:
        for writer in accepted:
            writer.close()
        server.close()
        await server.wait_closed()


async def test_a_runtime_that_closes_the_connection_on_accept_fails_as_unreachable(
    socket_path: str,
):
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")

    async def full(_reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        # Closes without a refusal.
        writer.close()

    server = await asyncio.start_unix_server(full, socket_path)
    try:
        with pytest.raises(EndpointConnectFailedError) as info:
            await asyncio.wait_for(ep.connect_session(_descriptor(socket_path)), 5)
        assert info.value.reason == "unreachable"
        assert info.value.recoverable is False
    finally:
        server.close()
        await server.wait_closed()


async def test_close_returns_once_the_runtime_has_ended_the_connection(
    socket_path: str,
):
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")
    caller_ended = asyncio.Event()
    release = asyncio.Event()

    async def runtime(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        # Keeps its side open after the caller ended its own, until released.
        while await reader.read(65536):
            pass
        caller_ended.set()
        await release.wait()
        writer.close()

    server = await asyncio.start_unix_server(runtime, socket_path)
    try:
        reader, writer = await asyncio.open_unix_connection(socket_path)
        transport = ep.EndpointTransport(reader, writer)
        session = ep._session_on(transport, ep.ConnectedSession("s-1", (), "r1"))
        assert session.runtime_id == "r1", "the handle names the runtime it reached"

        closing = asyncio.ensure_future(session.close())
        await asyncio.wait_for(caller_ended.wait(), 5)
        await asyncio.sleep(0.05)
        assert (
            not closing.done()
        ), "close() returned while the runtime had the connection open"

        release.set()
        await asyncio.wait_for(closing, 5)
    finally:
        release.set()
        server.close()
        await server.wait_closed()


async def test_close_closes_the_socket_when_the_runtime_never_ends_its_side(
    socket_path: str,
):
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")
    served: list[asyncio.StreamWriter] = []

    async def runtime(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        served.append(writer)
        while await reader.read(65536):
            pass

    server = await asyncio.start_unix_server(runtime, socket_path)
    try:
        reader, writer = await asyncio.open_unix_connection(socket_path)
        transport = ep.EndpointTransport(reader, writer)
        session = ep._session_on(transport, ep.ConnectedSession("s-1", (), "r1"))

        loop = asyncio.get_running_loop()
        started = loop.time()
        await asyncio.wait_for(session.close(), ep.ENDPOINT_CLOSE_TIMEOUT + 1)
        assert loop.time() - started >= ep.ENDPOINT_CLOSE_TIMEOUT - 0.05
        assert writer.is_closing()
    finally:
        for peer in served:
            peer.close()
        server.close()
        await server.wait_closed()


async def test_a_readiness_watch_ends_with_a_disconnected_runtime_when_the_connection_drops(
    socket_path: str,
):
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")

    async def runtime(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        # Drops the connection once the watch request arrives, before any state.
        await reader.read(65536)
        writer.close()

    server = await asyncio.start_unix_server(runtime, socket_path)
    try:
        reader, writer = await asyncio.open_unix_connection(socket_path)
        transport = ep.EndpointTransport(reader, writer)
        session = ep._session_on(transport, ep.ConnectedSession("s-1", (), "r1"))

        async def collect() -> list[Any]:
            return [state async for state in session.watch_readiness()]

        states = await asyncio.wait_for(collect(), 5)

        assert len(states) == 1
        stopped = states[0].runtime
        assert stopped.runtime_id == "r1"
        assert stopped.state.value == "stopped"
        assert stopped.reason is not None
        assert stopped.reason.value == "runtime-disconnected"
        assert stopped.recoverable is False
    finally:
        server.close()
        await server.wait_closed()


def test_a_capacity_refusal_becomes_a_recoverable_connect_failure():
    error = reconstruct_error(
        {
            "type": "error",
            "name": "ENDPOINT_CONNECT_FAILED",
            "code": 53631,
            "message": "Could not connect to the runtime (capacity): full",
            "typedFields": {"reason": "capacity", "recoverable": True},
        }
    )
    assert isinstance(error, EndpointConnectFailedError)
    assert error.reason == "capacity"
    assert error.recoverable is True


class _Owner:
    """An owner transport that answers every call with `reply`."""

    def __init__(self, reply: dict[str, Any]) -> None:
        self.reply = reply
        self.sent: list[dict[str, Any]] = []

    async def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.sent.append(payload)
        return self.reply

    def call_stream(self, payload: dict[str, Any]) -> AsyncIterator[dict[str, Any]]:
        raise NotImplementedError

    def call_duplex(self, payload: dict[str, Any], up: Any) -> AsyncIterator[Any]:
        raise NotImplementedError


async def test_mint_session_token_sends_the_grant_and_returns_the_reply():
    reply = {
        "type": "mintSessionToken",
        "descriptor": DESCRIPTOR,
        "sessionId": "s-1",
        "runtimeId": "r1",
        "expiresAt": 1796157385928,
    }
    owner = _Owner(reply)

    access = await ep.mint_session_token(
        owner, grant=("transcription/transcribe",), name="transcriber"
    )

    assert owner.sent == [
        {
            "type": "mintSessionToken",
            "grant": ["transcription/transcribe"],
            "name": "transcriber",
        }
    ]
    assert access == reply


async def test_mint_session_token_sends_the_limits():
    owner = _Owner({"type": "mintSessionToken"})

    await ep.mint_session_token(
        owner, grant=(), limits={"maxActiveRequests": 1, "maxQueuedRequests": 0}
    )

    assert owner.sent == [
        {
            "type": "mintSessionToken",
            "grant": [],
            "limits": {"maxActiveRequests": 1, "maxQueuedRequests": 0},
        }
    ]


async def test_a_session_transport_refuses_a_mint():
    session = Session(_Owner({}), "s-1", None, grant=())
    with pytest.raises(OwnerOnlyError):
        await session.transport.call({"type": "mintSessionToken", "grant": []})


async def test_a_session_transport_refuses_the_usage_report():
    session = Session(_Owner({}), "s-1", None, grant=())
    with pytest.raises(OwnerOnlyError):
        await session.transport.call({"type": "getSessionUsage"})


def test_a_limit_refusal_is_rebuilt_as_its_own_class():
    error = reconstruct_error(
        {
            "name": "SESSION_LIMIT_EXCEEDED",
            "code": 53632,
            "message": 'Session "s-1" cannot start another request now',
            "typedFields": {
                "sessionId": "s-1",
                "limit": "maxQueuedRequests",
                "value": 4,
                "recoverable": True,
            },
        }
    )

    assert isinstance(error, SessionLimitExceededError)
    assert not isinstance(error, CapabilityNotGrantedError)
    assert (error.session_id, error.limit, error.value) == (
        "s-1",
        "maxQueuedRequests",
        4,
    )
    assert error.recoverable is True


# ---- A real runtime ------------------------------------------------------

_INFERENCE = Path(__file__).resolve().parents[2] / "inference"
_OWNER_FIXTURE = _INFERENCE / "test/dist/test/fixtures/endpoint-owner.js"
_BARE = _INFERENCE / "node_modules/.bin/bare"


_needs_inference_build = pytest.mark.skipif(
    not (_OWNER_FIXTURE.exists() and _BARE.exists()),
    reason="needs `npm run build:test` in packages/inference",
)


async def _start_owner(
    home: str,
) -> tuple[subprocess.Popen[bytes], Path, dict[str, Any]]:
    result = Path(home) / "owner.json"
    owner = subprocess.Popen(
        [str(_BARE), str(_OWNER_FIXTURE), home, str(result)],
        cwd=_INFERENCE,
        stdout=subprocess.DEVNULL,
    )
    for _ in range(600):
        if result.exists() and result.stat().st_size > 0:
            break
        await asyncio.sleep(0.025)
    return owner, result, json.loads(result.read_text())


def _stop_owner(owner: subprocess.Popen[bytes], result: Path, home: str) -> None:
    # `.bin/bare` is a Node launcher whose kill would leave the runtime
    # process running, so the owner is asked to close its runtime.
    Path(f"{result}.close").write_text("")
    try:
        owner.wait(timeout=10)
    except subprocess.TimeoutExpired:
        owner.kill()
        owner.wait()
    shutil.rmtree(Path(home) / ".qvac", ignore_errors=True)


@_needs_inference_build
async def test_a_runtime_at_its_connection_limit_refuses_with_capacity():
    if not hasattr(asyncio, "open_unix_connection"):
        pytest.skip("asyncio cannot open a Unix socket on this platform")
    with tempfile.TemporaryDirectory(prefix="qv-") as home:
        owner, result, minted = await _start_owner(home)
        held: list[asyncio.StreamWriter] = []
        try:
            assert minted["ok"] is True
            descriptor = minted["access"]["unused"]["descriptor"]
            address = ep.parse_session_descriptor(descriptor).address
            # Connections that never send hello still hold a slot until the
            # handshake time limit.
            for _ in range(16):
                _reader, writer = await asyncio.open_unix_connection(address)
                held.append(writer)
            with pytest.raises(EndpointConnectFailedError) as info:
                await ep.connect_session(descriptor)
            assert info.value.reason == "capacity"
            assert info.value.recoverable is True

            held.pop().close()
            for _ in range(40):
                try:
                    session = await ep.connect_session(descriptor)
                    break
                except EndpointConnectFailedError as err:
                    assert err.reason == "capacity"
                    await asyncio.sleep(0.05)
            else:
                pytest.fail("no slot came free after a connection ended")
            await session.close()
        finally:
            for writer in held:
                writer.close()
            _stop_owner(owner, result, home)


@_needs_inference_build
async def test_a_runtime_of_inference_accepts_this_client():
    """The owner fixture of the inference tests runs the engine with an
    addon-free plugin and mints tokens; this client connects with them."""
    with tempfile.TemporaryDirectory(prefix="qv-") as home:
        result = Path(home) / "owner.json"
        owner = subprocess.Popen(
            [str(_BARE), str(_OWNER_FIXTURE), home, str(result)],
            cwd=_INFERENCE,
            stdout=subprocess.DEVNULL,
        )
        try:
            for _ in range(600):
                if result.exists() and result.stat().st_size > 0:
                    break
                await asyncio.sleep(0.025)
            minted = json.loads(result.read_text())
            assert minted["ok"] is True
            access = minted["access"]["watcher"]

            session = await ep.connect_session(access["descriptor"], client="python")
            assert session.session_id == access["sessionId"]
            assert session.grant == (
                "embedding/embed",
                "runtime/loggingStream",
                "transcription/transcribeStream",
            )

            reply = await session.transport.call(
                {"type": "embed", "modelId": "endpoint-test-model", "text": "four"}
            )
            assert reply["embedding"] == [4, 0.5]
            with pytest.raises(CapabilityNotGrantedError) as refused:
                await session.transport.call(
                    {
                        "type": "loadModel",
                        "modelSrc": "/no/such/model.gguf",
                        "modelType": "llamacpp-completion",
                    }
                )
            assert refused.value.session_id == access["sessionId"]

            restricted = minted["access"]["restricted"]
            closing = await ep.connect_session(restricted["descriptor"])
            await closing.close()
            with pytest.raises(SessionInvalidatedError) as closed:
                await closing.transport.call({"type": "heartbeat"})
            assert closed.value.reason == "closed"
            with pytest.raises(SessionTokenRejectedError):
                await ep.connect_session(restricted["descriptor"])

            logs = session.transport.call_stream(
                {"type": "loggingStream", "id": "__engine__"}
            )

            async def drain() -> None:
                async for _ in logs:
                    pass

            reading = asyncio.ensure_future(drain())
            await asyncio.sleep(0.2)
            # The owner closes its runtime, which ends every caller connection.
            # `.bin/bare` is a Node launcher whose kill would leave the runtime
            # process running.
            Path(f"{result}.close").write_text("")
            with pytest.raises(EndpointConnectionLostError):
                await asyncio.wait_for(reading, 10)
            await asyncio.sleep(0.05)
            with pytest.raises(SessionInvalidatedError) as later:
                await asyncio.wait_for(
                    session.transport.call({"type": "heartbeat"}), 10
                )
            assert later.value.reason == "disconnected"
        finally:
            Path(f"{result}.close").write_text("")
            try:
                owner.wait(timeout=10)
            except subprocess.TimeoutExpired:
                owner.kill()
                owner.wait()
            shutil.rmtree(Path(home) / ".qvac", ignore_errors=True)
