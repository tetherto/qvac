"""Sessions on a runtime that another process owns.

    # The runtime owner writes `access.descriptor` to the other process's stdin:
    access = await mint_session_token(
        client.transport, grant=["completion/completionStream"]
    )

    # The other process:
    session = await connect_session(sys.stdin.readline())
    run = completion(session.transport, model_id=model_id, history=[...])
    await session.close()

The descriptor names the local socket the owner's worker listens on (a named
pipe on Windows) and holds the token of one session. The connection carries
bare-rpc frames. Its first request is `hello`, with the token; every later
request is a request of the wire contract, framed as on a worker's own stream.
The runtime decides which session the connection runs as.
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from collections.abc import AsyncIterable, AsyncIterator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

import bare_rpc
import compact_encoding as cenc

from .bare_rpc_transport import _iter_json_lines, _json_or_raise, _pump_up
from .caller_session import Session
from .errors import (
    EndpointConnectFailedError,
    EndpointConnectionLostError,
    EndpointProtocolIncompatibleError,
    SessionTokenRejectedError,
)

ENDPOINT_PROTOCOL_VERSION = 1
ENDPOINT_PROTOCOL_VERSIONS = (ENDPOINT_PROTOCOL_VERSION,)

HELLO_COMMAND = 0
# The commands of the requests after `hello`. A command names how the answer
# is framed and is part of the endpoint's contract: the runtime refuses any
# other command, and a request whose framing does not match its command.
CALL_COMMAND = 1  # one reply
CALL_STREAM_COMMAND = 2  # a response stream of newline-delimited JSON
CALL_DUPLEX_COMMAND = 3  # a request stream and a response stream

SESSION_TOKEN_BYTES = 32

ENDPOINT_CONNECT_TIMEOUT = 5.0
"""Seconds that connecting and `hello` get together when `connect_session` is
given no `timeout`."""


class _Fields:
    """A compact-encoding codec of a tuple: its fields in order, each with its
    own codec."""

    def __init__(self, *codecs: Any) -> None:
        self._codecs = codecs

    def preencode(self, state: Any, values: tuple[Any, ...]) -> None:
        for codec, value in zip(self._codecs, values):
            codec.preencode(state, value)

    def encode(self, state: Any, values: tuple[Any, ...]) -> None:
        for codec, value in zip(self._codecs, values):
            codec.encode(state, value)

    def decode(self, state: Any) -> tuple[Any, ...]:
        return tuple(codec.decode(state) for codec in self._codecs)


# address, token, runtime id
_DESCRIPTOR = _Fields(cenc.string, cenc.fixed(SESSION_TOKEN_BYTES), cenc.string)
# protocol, token, client label
_HELLO_REQUEST = _Fields(cenc.uint, cenc.fixed(SESSION_TOKEN_BYTES), cenc.string)
# protocol, session id, grant, runtime id
_HELLO_RESPONSE = _Fields(cenc.uint, cenc.string, cenc.array(cenc.string), cenc.string)

_DESCRIPTOR_PREFIX = "qvac-session-"
_VERSION = re.compile(r"[0-9]{1,4}")
_HEX = re.compile(r"(?:[0-9a-f]{2})*")


@dataclass(frozen=True)
class SessionDescriptor:
    """What a runtime owner hands to a caller: where the runtime listens and
    the token of one session."""

    address: str
    token: bytes = field(repr=False)
    runtime_id: str


def encode_session_descriptor(descriptor: SessionDescriptor) -> str:
    """`qvac-session-<protocol version>:<hex of the encoded descriptor>`"""
    body = cenc.encode(
        _DESCRIPTOR, (descriptor.address, descriptor.token, descriptor.runtime_id)
    )
    return f"{_DESCRIPTOR_PREFIX}{ENDPOINT_PROTOCOL_VERSION}:{body.hex()}"


def parse_session_descriptor(text: str) -> SessionDescriptor:
    """Raises `EndpointProtocolIncompatibleError` when the text is not a
    session descriptor or names a protocol version this side does not speak.
    The text holds a token, so the error carries no part of it other than a
    version number."""
    prefix, colon, body = text.strip().partition(":")
    version = prefix[len(_DESCRIPTOR_PREFIX) :]
    if (
        not colon
        or not prefix.startswith(_DESCRIPTOR_PREFIX)
        or not _VERSION.fullmatch(version)
    ):
        raise EndpointProtocolIncompatibleError("unknown", ENDPOINT_PROTOCOL_VERSIONS)
    if int(version) not in ENDPOINT_PROTOCOL_VERSIONS:
        raise EndpointProtocolIncompatibleError(version, ENDPOINT_PROTOCOL_VERSIONS)
    if not _HEX.fullmatch(body):
        raise EndpointProtocolIncompatibleError(
            "unreadable", ENDPOINT_PROTOCOL_VERSIONS
        )
    try:
        address, token, runtime_id = cenc.decode(_DESCRIPTOR, bytes.fromhex(body))
    except Exception:
        # Not chained: a decoding error may quote the bytes it could not read.
        raise EndpointProtocolIncompatibleError(
            "unreadable", ENDPOINT_PROTOCOL_VERSIONS
        ) from None
    return SessionDescriptor(address, token, runtime_id)


class EndpointTransport:
    """A `Transport` over a session connection. The runtime runs every request
    sent here as the session the connection's token selected, whatever
    `sessionId` the payload carries."""

    def __init__(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self._failure: Exception | None = None
        self._closed_here = False
        self._rpc = bare_rpc.RPC(
            bare_rpc.StreamTransport(reader, writer), on_error=self._on_failure
        )

    def _on_failure(self, error: Exception) -> None:
        self._failure = error

    async def hello(
        self, token: bytes, client: str
    ) -> tuple[str, tuple[str, ...], str]:
        """Redeems `token` and returns the id and the grant of the session the
        runtime opened for it, and the id of the runtime that answered."""
        request = cenc.encode(
            _HELLO_REQUEST, (ENDPOINT_PROTOCOL_VERSION, token, client)
        )
        try:
            reply = await self._rpc.request(HELLO_COMMAND, request)
        except bare_rpc.RPCRemoteError as err:
            if err.code == "SESSION_TOKEN_REJECTED":
                raise SessionTokenRejectedError(cause=err) from err
            if err.code == "ENDPOINT_PROTOCOL_INCOMPATIBLE":
                raise EndpointProtocolIncompatibleError(
                    ENDPOINT_PROTOCOL_VERSION, ENDPOINT_PROTOCOL_VERSIONS, cause=err
                ) from err
            raise EndpointConnectFailedError(err.message, cause=err) from err
        except Exception as err:
            raise EndpointConnectFailedError(
                str(err) or type(err).__name__, cause=err
            ) from err
        try:
            _, session_id, grant, runtime_id = cenc.decode(_HELLO_RESPONSE, reply)
        except Exception as err:
            raise EndpointConnectFailedError(
                "the runtime's answer to hello could not be read", cause=err
            ) from err
        return session_id, tuple(grant), runtime_id

    async def close(self) -> None:
        """Closes the connection. The runtime closes the session when its
        connection ends."""
        self._closed_here = True
        await self._rpc.close()

    @contextmanager
    def _lost_errors(self) -> Iterator[None]:
        """Raises `EndpointConnectionLostError` for a call that the end of the
        connection cut off, and for a call made after it. bare-rpc fails those
        calls with `CHANNEL_CLOSED` when the connection ended without a fault,
        and with the fault itself otherwise."""
        try:
            yield
        except Exception as err:
            closed = (
                isinstance(err, bare_rpc.RPCError)
                and not isinstance(err, bare_rpc.RPCRemoteError)
                and err.code == "CHANNEL_CLOSED"
            )
            if not closed and err is not self._failure:
                raise
            raise EndpointConnectionLostError(
                "session-closed" if self._closed_here else "runtime-lost", cause=err
            ) from err

    # ---- Transport protocol ----------------------------------------------

    async def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lost_errors():
            data = await self._rpc.request(
                CALL_COMMAND, json.dumps(payload).encode("utf-8")
            )
        response: dict[str, Any] = _json_or_raise(data)
        return response

    async def call_stream(
        self, payload: dict[str, Any]
    ) -> AsyncIterator[dict[str, Any]]:
        with self._lost_errors():
            stream = await self._rpc.request_with_response_stream(
                CALL_STREAM_COMMAND, json.dumps(payload).encode("utf-8")
            )
            try:
                async for value in _iter_json_lines(stream):
                    yield value
            finally:
                # A reader that stops early destroys the stream, and the
                # runtime stops the request. Does nothing once the stream ended.
                stream.destroy()

    async def call_duplex(
        self, payload: dict[str, Any], up: AsyncIterable[bytes]
    ) -> AsyncIterator[dict[str, Any]]:
        with self._lost_errors():
            outgoing, incoming = await self._rpc.create_bidirectional_stream(
                CALL_DUPLEX_COMMAND
            )
            await outgoing.write(json.dumps(payload).encode("utf-8"))

        pump_task = asyncio.ensure_future(_pump_up(up, outgoing, incoming))
        try:
            with self._lost_errors():
                async for value in _iter_json_lines(incoming):
                    yield value
        finally:
            # As in call_stream: a reader that stops early stops the request.
            incoming.destroy()
            if not pump_task.done():
                pump_task.cancel()
            try:
                await pump_task
            except asyncio.CancelledError:
                pass


async def _open_socket(
    address: str,
) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    if sys.platform == "win32":
        loop = asyncio.get_running_loop()
        reader = asyncio.StreamReader()
        protocol = asyncio.StreamReaderProtocol(reader)
        transport, _ = await loop.create_pipe_connection(  # type: ignore[attr-defined]
            lambda: protocol, address
        )
        return reader, asyncio.StreamWriter(transport, protocol, reader, loop)
    else:
        return await asyncio.open_unix_connection(address)


async def _connect(descriptor: SessionDescriptor, client: str) -> Session:
    try:
        reader, writer = await _open_socket(descriptor.address)
    except OSError as err:
        raise EndpointConnectFailedError(
            err.strerror or type(err).__name__, cause=err
        ) from err
    transport = EndpointTransport(reader, writer)
    try:
        session_id, grant, runtime_id = await transport.hello(descriptor.token, client)
        if runtime_id != descriptor.runtime_id:
            raise EndpointConnectFailedError(
                "a different runtime answered at this address"
            )
    except BaseException:
        await transport.close()
        raise
    # The runtime opened the session before it answered `hello`, so there is
    # no `openSession` to send.
    return Session(transport, session_id, None, grant=grant, disconnect=transport.close)


async def connect_session(
    descriptor: str,
    *,
    timeout: float = ENDPOINT_CONNECT_TIMEOUT,
    client: str | None = None,
) -> Session:
    """Connects to a runtime that another process owns and returns the session
    its owner minted the descriptor for. The handle is the `Session` that
    `open_session` returns: pass `session.transport` to any wrapper or stub.
    Its calls go to that runtime and are limited to the grant the owner chose;
    the runtime, not this process, decides which session the connection runs
    as. No worker is started in this process.

    A descriptor works once. `session.close()` ends the session and closes the
    connection; the runtime keeps running. When the connection ends any other
    way, calls in flight and later calls raise `EndpointConnectionLostError`,
    and connecting again needs a new descriptor from the runtime owner.

    `descriptor` is the `descriptor` of a `mint_session_token` result.
    `timeout` is the number of seconds that connecting and being admitted by
    the runtime get together. `client` labels this process in the runtime's
    logs.

    Raises `EndpointProtocolIncompatibleError` when the text is not a
    descriptor this SDK version understands, before any socket is opened;
    `SessionTokenRejectedError` when the token was already used or has
    expired; and `EndpointConnectFailedError` when the runtime cannot be
    reached or does not answer in time."""
    parsed = parse_session_descriptor(descriptor)
    try:
        return await asyncio.wait_for(_connect(parsed, client or ""), timeout)
    except asyncio.TimeoutError as err:
        raise EndpointConnectFailedError(
            f"no answer within {timeout:g} s", cause=err
        ) from err


__all__ = [
    "ENDPOINT_CONNECT_TIMEOUT",
    "ENDPOINT_PROTOCOL_VERSION",
    "ENDPOINT_PROTOCOL_VERSIONS",
    "EndpointTransport",
    "SessionDescriptor",
    "connect_session",
    "encode_session_descriptor",
    "parse_session_descriptor",
]
