"""Unit tests for tetherto.qvac_sdk.session_endpoint: the descriptor and
`hello` codecs against values the JS codec produced, and `connect_session`
against a Unix-socket server in this process that speaks bare-rpc as the
runtime's listener does."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from collections.abc import AsyncIterator, Iterator
from contextlib import suppress
from typing import Any

import bare_rpc
import compact_encoding as cenc
import pytest

from tetherto.qvac_sdk import _api as api
from tetherto.qvac_sdk.caller_session import Session
from tetherto.qvac_sdk.errors import (
    CapabilityNotGrantedError,
    EndpointConnectFailedError,
    EndpointConnectionLostError,
    EndpointProtocolIncompatibleError,
    InvalidResponseError,
    SessionInvalidatedError,
    SessionTokenRejectedError,
)
from tetherto.qvac_sdk.session_endpoint import (
    _HELLO_REQUEST,
    _HELLO_RESPONSE,
    HELLO_COMMAND,
    SessionDescriptor,
    connect_session,
    encode_session_descriptor,
    parse_session_descriptor,
)

TOKEN = bytes(range(32))
RUNTIME_ID = "a1b2c3d4e5f60718"
SESSION_ID = "session-1"

# Produced by the JS codec (compact-encoding, with the field order of
# packages/inference/src/endpoint/protocol.ts) for the address
# "/tmp/qvac/ep/4242.a1b2c3", TOKEN and RUNTIME_ID; for a `hello` request of
# protocol 1, TOKEN and the client label "caller-é"; and for a `hello`
# response of protocol 1, SESSION_ID, the two permissions below and RUNTIME_ID.
JS_DESCRIPTOR = (
    "qvac-session-1:182f746d702f717661632f65702f343234322e613162326333"
    "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
    "1061316232633364346535663630373138"
)
JS_HELLO_REQUEST = (
    "01000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
    "0963616c6c65722dc3a9"
)
JS_HELLO_RESPONSE = (
    "010973657373696f6e2d31021b636f6d706c6574696f6e2f636f6d706c6574696f6e"
    "53747265616d1172756e74696d652f6c6f61644d6f64656c"
    "1061316232633364346535663630373138"
)


def test_a_descriptor_from_the_js_codec_round_trips():
    parsed = parse_session_descriptor(JS_DESCRIPTOR)

    assert parsed == SessionDescriptor("/tmp/qvac/ep/4242.a1b2c3", TOKEN, RUNTIME_ID)
    assert encode_session_descriptor(parsed) == JS_DESCRIPTOR
    assert (
        parse_session_descriptor(f"  {JS_DESCRIPTOR}\n") == parsed
    ), "a descriptor read as a line of stdin parses with its line ending"
    assert TOKEN.hex() not in repr(parsed) and repr(TOKEN) not in repr(parsed)


def test_the_hello_codecs_match_the_js_codec():
    request = cenc.encode(_HELLO_REQUEST, (1, TOKEN, "caller-é"))
    assert request.hex() == JS_HELLO_REQUEST

    response = cenc.decode(_HELLO_RESPONSE, bytes.fromhex(JS_HELLO_RESPONSE))
    assert response == (
        1,
        SESSION_ID,
        ["completion/completionStream", "runtime/loadModel"],
        RUNTIME_ID,
    )


_BODY = JS_DESCRIPTOR.partition(":")[2]


@pytest.mark.parametrize(
    ("text", "offered"),
    [
        ("not a descriptor", "unknown"),
        ("qvac-session-1", "unknown"),
        (f"qvac-session-:{_BODY}", "unknown"),
        (f"qvac-session-2:{_BODY}", "2"),
        (f"qvac-session-1:{_BODY.upper()}", "unreadable"),
        (f"qvac-session-1:{_BODY[:-1]}", "unreadable"),
        (f"qvac-session-1:{_BODY[:40]}", "unreadable"),
        ("qvac-session-1:", "unreadable"),
    ],
    ids=[
        "other-text",
        "no-colon",
        "no-version",
        "newer-version",
        "uppercase-hex",
        "odd-hex-length",
        "cut-short",
        "empty-body",
    ],
)
def test_text_that_is_not_a_usable_descriptor_is_refused(text: str, offered: str):
    with pytest.raises(EndpointProtocolIncompatibleError) as info:
        parse_session_descriptor(text)
    assert info.value.offered == offered
    assert info.value.supported == (1,)


@pytest.mark.parametrize(
    "text",
    [
        f"qvac-session-{TOKEN.hex()}:{_BODY}",
        f"qvac-session-1:{_BODY[:-2]}",
        f"qvac-session-9:{_BODY}",
    ],
    ids=["token-as-version", "cut-short", "newer-version"],
)
def test_a_refused_descriptor_leaves_no_token_in_the_error(text: str):
    with pytest.raises(EndpointProtocolIncompatibleError) as info:
        parse_session_descriptor(text)
    shown = f"{info.value} {info.value!r} {info.value.offered}"
    assert TOKEN.hex() not in shown
    assert TOKEN.hex()[:16] not in shown
    assert info.value.__cause__ is None


# The command ids of packages/inference/src/endpoint/spec/hrpc/hrpc.json for
# `call`, `call-stream` and `call-duplex`. Written out here, not imported from
# the client, so that a wrong constant in the client fails these tests.
CONTRACT_COMMANDS = (1, 2, 3)


class FakeRuntime:
    """The runtime's side of the session endpoint on a Unix socket: it answers
    `hello` for one token and then serves requests of the wire contract that
    arrive on a command of the endpoint's contract."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.runtime_id = RUNTIME_ID
        self.grant = ["completion/completionStream"]
        self.answer_hello = True
        self.hellos: list[str] = []
        # (bare-rpc command, payload) of every request after `hello`.
        self.requests: list[tuple[int, dict[str, Any]]] = []
        self.disconnected = asyncio.Event()
        self._server: asyncio.AbstractServer | None = None
        self._writers: list[asyncio.StreamWriter] = []
        self._serving: set[asyncio.Task[Any]] = set()

    def descriptor(self, token: bytes = TOKEN) -> str:
        return encode_session_descriptor(
            SessionDescriptor(self.path, token, RUNTIME_ID)
        )

    async def start(self) -> None:
        self._server = await asyncio.start_unix_server(self._accept, self.path)

    async def stop(self) -> None:
        self.end_connections()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
        if self._serving:
            await asyncio.wait(self._serving, timeout=5)

    def end_connections(self) -> None:
        for writer in self._writers:
            writer.close()

    def corrupt_connections(self) -> None:
        """Sends a frame of a message type bare-rpc does not define, which
        fails the peer's session instead of ending it."""
        for writer in self._writers:
            writer.write((1).to_bytes(4, "little") + b"\x7f")

    async def received(self, kind: str) -> None:
        while not any(payload["type"] == kind for _, payload in self.requests):
            await asyncio.sleep(0.01)

    async def _accept(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        task = asyncio.current_task()
        assert task is not None
        self._serving.add(task)
        self._writers.append(writer)
        hello_seen = False

        async def on_request(req: bare_rpc.IncomingRequest) -> None:
            nonlocal hello_seen
            if req.command == HELLO_COMMAND:
                # As the listener: one `hello` per connection.
                if hello_seen:
                    writer.close()
                    return
                hello_seen = True
                await self._hello(req)
            elif req.command not in CONTRACT_COMMANDS:
                # As the listener: bare-rpc answers the request with this error.
                raise bare_rpc.RPCRemoteError(
                    f"Unknown request type received: command {req.command}",
                    "RPC_UNKNOWN_REQUEST_TYPE",
                )
            else:
                await self._serve(req)

        rpc = bare_rpc.RPC(
            bare_rpc.StreamTransport(reader, writer), on_request=on_request
        )
        with suppress(Exception):
            await rpc.wait()
        self.disconnected.set()

    async def _hello(self, req: bare_rpc.IncomingRequest) -> None:
        assert req.data is not None
        protocol, token, client = cenc.decode(_HELLO_REQUEST, req.data)
        self.hellos.append(client)
        if not self.answer_hello:
            await asyncio.Event().wait()
        if token != TOKEN:
            raise bare_rpc.RPCRemoteError(
                "The session token is unknown, expired or already used",
                "SESSION_TOKEN_REJECTED",
            )
        await req.reply(
            cenc.encode(
                _HELLO_RESPONSE, (protocol, SESSION_ID, self.grant, self.runtime_id)
            )
        )

    async def _serve(self, req: bare_rpc.IncomingRequest) -> None:
        if req.data is None:
            # A duplex call: the payload is the first chunk of the request
            # stream, and each later chunk is echoed as one frame.
            chunks = req.request_stream
            assert chunks is not None
            out = await req.create_response_stream()
            first = await chunks.read()
            assert first is not None
            payload = json.loads(first)
            self.requests.append((req.command, payload))
            async for chunk in chunks:
                await out.write(_line({"type": payload["type"], "echo": chunk.hex()}))
            await out.end()
            return

        payload = json.loads(req.data)
        self.requests.append((req.command, payload))
        kind = payload["type"]
        if kind == "stall":
            await asyncio.Event().wait()
        elif kind in ("stream", "stallingStream"):
            out = await req.create_response_stream()
            await out.write(_line({"type": kind, "token": "a"}))
            if kind == "stallingStream":
                await asyncio.Event().wait()
            await out.write(_line({"type": kind, "token": "b"}))
            await out.end()
        elif kind == "refused":
            await req.reply(
                json.dumps(
                    {
                        "type": "error",
                        "name": "CAPABILITY_NOT_GRANTED",
                        "message": "refused",
                        "typedFields": {
                            "operation": "refused",
                            "sessionId": SESSION_ID,
                            "required": "completion/completionStream",
                        },
                    }
                ).encode("utf-8")
            )
        else:
            await req.reply(json.dumps({"type": kind, "success": True}).encode("utf-8"))


def _line(frame: dict[str, Any]) -> bytes:
    return json.dumps(frame).encode("utf-8") + b"\n"


@pytest.fixture
def socket_path() -> Iterator[str]:
    # pytest's tmp_path is longer than the 104 bytes macOS gives a socket path.
    with tempfile.TemporaryDirectory(prefix="qvac-ep-") as directory:
        yield os.path.join(directory, "s")


@pytest.fixture
async def runtime(socket_path: str) -> AsyncIterator[FakeRuntime]:
    if not hasattr(asyncio, "start_unix_server"):
        pytest.skip("asyncio cannot serve a Unix socket on this platform")
    fake = FakeRuntime(socket_path)
    await fake.start()
    yield fake
    await fake.stop()


async def test_connect_session_returns_the_session_of_the_token(runtime: FakeRuntime):
    session = await connect_session(runtime.descriptor(), client="unit-test")

    assert isinstance(session, Session)
    assert session.session_id == SESSION_ID
    assert session.grant == ("completion/completionStream",)
    assert runtime.hellos == ["unit-test"]

    reply = await session.transport.call({"type": "heartbeat"})
    assert reply == {"type": "heartbeat", "success": True}
    assert runtime.requests[-1][1] == {"type": "heartbeat", "sessionId": SESSION_ID}
    await session.close()


async def test_streams_and_error_replies_are_read_as_on_a_worker_stream(
    runtime: FakeRuntime,
):
    session = await connect_session(runtime.descriptor())

    frames = [f async for f in session.transport.call_stream({"type": "stream"})]
    assert frames == [
        {"type": "stream", "token": "a"},
        {"type": "stream", "token": "b"},
    ]

    async def up() -> AsyncIterator[bytes]:
        yield b"\x01"
        yield b"\x02"

    echoed = [f async for f in session.transport.call_duplex({"type": "duplex"}, up())]
    assert echoed == [
        {"type": "duplex", "echo": "01"},
        {"type": "duplex", "echo": "02"},
    ]

    with pytest.raises(CapabilityNotGrantedError) as info:
        await session.transport.call({"type": "refused"})
    assert info.value.required == "completion/completionStream"
    await session.close()


async def test_reply_stream_and_duplex_requests_are_sent_on_commands_1_2_and_3(
    runtime: FakeRuntime,
):
    session = await connect_session(runtime.descriptor())

    await session.transport.call({"type": "heartbeat"})
    async for _ in session.transport.call_stream({"type": "stream"}):
        pass

    async def up() -> AsyncIterator[bytes]:
        yield b"\x01"

    async for _ in session.transport.call_duplex({"type": "duplex"}, up()):
        pass
    await session.transport.call({"type": "heartbeat"})
    await session.close()

    assert [(command, payload["type"]) for command, payload in runtime.requests] == [
        (1, "heartbeat"),
        (2, "stream"),
        (3, "duplex"),
        (1, "heartbeat"),
        (1, "closeSession"),
    ]


async def test_close_sends_close_session_on_the_socket_and_then_closes_it(
    runtime: FakeRuntime,
):
    session = await connect_session(runtime.descriptor())

    await session.close()

    assert runtime.requests[-1][1] == {"type": "closeSession", "sessionId": SESSION_ID}
    # The fake runtime keeps a connection open after `closeSession`, so the
    # end of the connection is this side's doing.
    await asyncio.wait_for(runtime.disconnected.wait(), timeout=5)
    with pytest.raises(SessionInvalidatedError) as info:
        await session.transport.call({"type": "heartbeat"})
    assert info.value.reason == "closed"


async def test_a_token_the_runtime_rejects_is_a_typed_error(runtime: FakeRuntime):
    other = bytes(reversed(TOKEN))
    descriptor = runtime.descriptor(other)

    with pytest.raises(SessionTokenRejectedError) as info:
        await connect_session(descriptor)

    assert descriptor not in str(info.value) and other.hex() not in str(info.value)
    await asyncio.wait_for(runtime.disconnected.wait(), timeout=5)


async def test_an_answer_from_another_runtime_fails_the_connect(runtime: FakeRuntime):
    runtime.runtime_id = "ffffffffffffffff"

    with pytest.raises(EndpointConnectFailedError) as info:
        await connect_session(runtime.descriptor())

    assert info.value.details == "a different runtime answered at this address"
    await asyncio.wait_for(runtime.disconnected.wait(), timeout=5)


async def test_a_hello_without_an_answer_fails_at_the_timeout(runtime: FakeRuntime):
    runtime.answer_hello = False

    with pytest.raises(EndpointConnectFailedError) as info:
        await asyncio.wait_for(
            connect_session(runtime.descriptor(), timeout=0.2), timeout=5
        )

    assert info.value.details == "no answer within 0.2 s"
    assert runtime.hellos == [""], "the runtime had the hello and did not answer"
    await asyncio.wait_for(runtime.disconnected.wait(), timeout=5)


async def test_an_address_nothing_listens_on_fails_the_connect(socket_path: str):
    descriptor = encode_session_descriptor(
        SessionDescriptor(socket_path, TOKEN, RUNTIME_ID)
    )

    with pytest.raises(EndpointConnectFailedError):
        await asyncio.wait_for(connect_session(descriptor), timeout=5)


@pytest.mark.parametrize("ending", ["end_connections", "corrupt_connections"])
async def test_a_lost_connection_fails_calls_in_flight_and_later_calls(
    runtime: FakeRuntime, ending: str
):
    session = await connect_session(runtime.descriptor())
    call = asyncio.ensure_future(session.transport.call({"type": "stall"}))
    stream = session.transport.call_stream({"type": "stallingStream"})
    assert await anext(stream) == {"type": "stallingStream", "token": "a"}
    await asyncio.wait_for(runtime.received("stall"), timeout=5)

    getattr(runtime, ending)()

    for pending in (call, anext(stream)):
        with pytest.raises(EndpointConnectionLostError) as info:
            await asyncio.wait_for(pending, timeout=5)
        assert info.value.reason == "runtime-lost"
        assert info.value.terminal is True

    with pytest.raises(EndpointConnectionLostError) as later:
        await session.transport.call({"type": "heartbeat"})
    assert later.value.reason == "runtime-lost"
    with pytest.raises(EndpointConnectionLostError):
        await anext(session.transport.call_stream({"type": "stream"}))


class _Owner:
    """An owner transport that answers `mintSessionToken` with `reply`."""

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


async def test_mint_session_token_sends_the_grant_and_returns_the_access():
    owner = _Owner(
        {
            "type": "mintSessionToken",
            "descriptor": JS_DESCRIPTOR,
            "tokenId": "t-1",
            "sessionId": SESSION_ID,
            "runtimeId": RUNTIME_ID,
            "expiresAt": 1796157385928,
        }
    )

    access = await api.mint_session_token(
        owner, "transcriber", grant=("transcription/transcribe",)
    )
    await api.mint_session_token(owner, grant=[])

    assert owner.sent == [
        {
            "type": "mintSessionToken",
            "name": "transcriber",
            "grant": ["transcription/transcribe"],
        },
        {"type": "mintSessionToken", "grant": []},
    ]
    assert access.descriptor == JS_DESCRIPTOR
    assert (access.token_id, access.session_id, access.runtime_id) == (
        "t-1",
        SESSION_ID,
        RUNTIME_ID,
    )
    assert access.expires_at == 1796157385928


async def test_a_malformed_mint_reply_is_refused_without_quoting_the_descriptor():
    owner = _Owner({"type": "mintSessionToken", "descriptor": JS_DESCRIPTOR})

    with pytest.raises(InvalidResponseError) as info:
        await api.mint_session_token(owner, grant=[])

    assert JS_DESCRIPTOR not in str(info.value)
    assert info.value.__cause__ is None

    with pytest.raises(InvalidResponseError):
        await api.mint_session_token(_Owner({"type": "heartbeat"}), grant=[])
