"""Sessions on a runtime that another process owns.

    # The runtime owner hands `access["descriptor"]` to the other process,
    # for example on its standard input:
    access = await mint_session_token(client.transport, grant=["embedding/embed"])

    # The other process:
    session = await connect_session(sys.stdin.readline())
    result = await embed(session.transport, model_id=model_id, text="hello")
    await session.close()

The descriptor names the local socket the runtime listens on (a named pipe on
Windows) and holds the token of one session. A connection speaks the bare-rpc
JSON framing the worker's own channel uses. Its first two requests, hello and
prove, exchange HMAC-SHA256 proofs of the token, which never crosses the
connection; the caller checks the runtime's proof before it sends its own.
After them the runtime runs every request as the session the token opened.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import os
import sys
from collections.abc import AsyncIterable, AsyncIterator, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import bare_rpc

from ._transport import Transport
from .bare_rpc_transport import _iter_json_lines, _json_or_raise
from .caller_session import Session
from .errors import (
    EndpointConnectFailedError,
    EndpointConnectionLostError,
    EndpointProtocolIncompatibleError,
    InvalidResponseError,
    reconstruct_error,
)

ENDPOINT_PROTOCOL = "qvac-runtime-endpoint"
ENDPOINT_PROTOCOL_VERSION = 1
ENDPOINT_CONNECT_TIMEOUT = 5.0
"""Seconds that connecting and the handshake get together by default."""
ENDPOINT_CLOSE_TIMEOUT = 2.0
"""Seconds `close()` waits for the runtime to end its side of the connection
before it closes the socket itself."""

_DESCRIPTOR_PREFIX = "qvac-session-"
_NONCE_BYTES = 32


@dataclass(frozen=True)
class SessionDescriptor:
    address: str
    token: bytes
    runtime_id: str


def parse_session_descriptor(text: str) -> SessionDescriptor:
    """Reads `qvac-session-<version>:<hex of the UTF-8 JSON>`. The text holds a
    token, so it never goes into an error."""
    trimmed = text.strip()
    prefix, colon, body = trimmed.partition(":")
    if not prefix.startswith(_DESCRIPTOR_PREFIX) or not colon:
        raise EndpointProtocolIncompatibleError("unknown", [ENDPOINT_PROTOCOL_VERSION])
    version = prefix[len(_DESCRIPTOR_PREFIX) :]
    if version != str(ENDPOINT_PROTOCOL_VERSION):
        offered = version if version.isdigit() and len(version) <= 4 else "unknown"
        raise EndpointProtocolIncompatibleError(offered, [ENDPOINT_PROTOCOL_VERSION])
    parsed = _read_descriptor_body(body)
    # Raised outside the `except` that caught the parse failure: inside it the
    # error's `__context__` would keep that failure, whose text can hold the token.
    if parsed is None:
        raise EndpointProtocolIncompatibleError(
            "unreadable", [ENDPOINT_PROTOCOL_VERSION]
        )
    return parsed


def _read_descriptor_body(body: str) -> SessionDescriptor | None:
    try:
        fields = json.loads(bytes.fromhex(body).decode("utf-8"))
        address, token, runtime_id = (
            fields["address"],
            bytes.fromhex(fields["token"]),
            fields["runtimeId"],
        )
    except Exception:
        return None
    if not (isinstance(address, str) and address and isinstance(runtime_id, str)):
        return None
    if len(token) != 32:
        return None
    return SessionDescriptor(address, token, runtime_id)


def _hmac(key: bytes, data: bytes) -> bytes:
    return hmac.new(key, data, hashlib.sha256).digest()


def derive_token_keys(token: bytes) -> tuple[bytes, bytes]:
    """The token id the hello names, and the key of both proofs."""
    return (
        _hmac(token, f"{ENDPOINT_PROTOCOL} token id".encode()),
        _hmac(token, f"{ENDPOINT_PROTOCOL} proof key".encode()),
    )


def compute_proof(
    key: bytes, role: str, address: str, caller_nonce: str, runtime_nonce: str
) -> str:
    text = (
        f"{ENDPOINT_PROTOCOL} proof\n{role}\n{address}\n{caller_nonce}\n{runtime_nonce}"
    )
    return _hmac(key, text.encode("utf-8")).hex()


async def _handshake_call(rpc: bare_rpc.RPC, body: dict[str, Any]) -> dict[str, Any]:
    try:
        data = await rpc.request(command=0, data=json.dumps(body).encode("utf-8"))
    except bare_rpc.RPCRemoteError:
        raise
    except (bare_rpc.RPCError, OSError, ConnectionError) as err:
        raise EndpointConnectFailedError(
            "unreachable",
            "the runtime closed the connection during the handshake",
            cause=err,
        ) from err
    # The process at the address is not checked yet, so its reply may be anything.
    reply = _read_reply(data)
    if reply is not None and reply.get("type") == "error":
        raise reconstruct_error(reply)
    if reply is None or reply.get("type") != body["type"]:
        raise EndpointProtocolIncompatibleError(
            "unreadable", [ENDPOINT_PROTOCOL_VERSION]
        )
    return reply


def _read_reply(data: bytes) -> dict[str, Any] | None:
    try:
        reply = json.loads(data.decode("utf-8"))
    except ValueError:
        return None
    return reply if isinstance(reply, dict) else None


@dataclass(frozen=True)
class ConnectedSession:
    session_id: str
    grant: tuple[str, ...]
    runtime_id: str


async def handshake_as_caller(
    rpc: bare_rpc.RPC, descriptor: SessionDescriptor, client: str | None
) -> ConnectedSession:
    token_id, key = derive_token_keys(descriptor.token)
    caller_nonce = os.urandom(_NONCE_BYTES).hex()
    hello_body: dict[str, Any] = {
        "type": "__endpointHello",
        "protocol": ENDPOINT_PROTOCOL,
        "version": ENDPOINT_PROTOCOL_VERSION,
        "tokenId": token_id.hex(),
        "nonce": caller_nonce,
    }
    if client:
        hello_body["client"] = client
    hello = await _handshake_call(rpc, hello_body)
    runtime_nonce = str(hello.get("nonce", ""))
    expected = compute_proof(
        key, "runtime", descriptor.address, caller_nonce, runtime_nonce
    )
    if not hmac.compare_digest(str(hello.get("proof", "")), expected):
        raise EndpointConnectFailedError(
            "wrong-runtime",
            "the process at the address did not prove that it holds the token",
        )
    proof = compute_proof(
        key, "caller", descriptor.address, caller_nonce, runtime_nonce
    )
    prove = await _handshake_call(rpc, {"type": "__endpointProve", "proof": proof})
    session_id, grant = prove.get("sessionId"), prove.get("grant", [])
    if not isinstance(session_id, str) or not isinstance(grant, list):
        raise EndpointProtocolIncompatibleError(
            "unreadable", [ENDPOINT_PROTOCOL_VERSION]
        )
    return ConnectedSession(
        session_id,
        tuple(str(p) for p in grant),
        str(hello.get("runtimeId", "")),
    )


class EndpointTransport:
    """A `Transport` over a caller connection. The runtime runs every request
    sent here as the session the connection's token opened."""

    def __init__(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self.session_id = ""
        self._writer = writer
        self.rpc = bare_rpc.RPC(bare_rpc.StreamTransport(reader, writer))

    async def close(self) -> None:
        """Ends the connection without waiting for the runtime."""
        await self.rpc.close()

    async def disconnect(self) -> None:
        """Ends the connection and returns once the runtime has ended its side
        too. The runtime closes the session and frees the connection's slot as
        it ends the connection, so a connect made right after finds the slot
        free. A named pipe has no half-close, so it is closed at once."""
        try:
            if self._writer.can_write_eof():
                try:
                    self._writer.write_eof()
                except OSError:
                    pass
                else:
                    # A runtime that never ends its side would hold close() forever.
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(self.rpc.wait(), ENDPOINT_CLOSE_TIMEOUT)
        finally:
            await self.rpc.close()

    @contextmanager
    def _lost_errors(self) -> Iterator[None]:
        """A call the end of the connection cut off raises
        `EndpointConnectionLostError`; bare-rpc fails it with `CHANNEL_CLOSED`
        or with the fault of the connection."""
        try:
            yield
        except bare_rpc.RPCRemoteError:
            raise
        except (bare_rpc.RPCError, OSError, ConnectionError) as err:
            raise EndpointConnectionLostError(self.session_id, cause=err) from err

    # ---- Transport protocol ----------------------------------------------

    async def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lost_errors():
            data = await self.rpc.request(
                command=0, data=json.dumps(payload).encode("utf-8")
            )
        response: dict[str, Any] = _json_or_raise(data)
        return response

    async def call_stream(
        self, payload: dict[str, Any]
    ) -> AsyncIterator[dict[str, Any]]:
        with self._lost_errors():
            stream = await self.rpc.request_with_response_stream(
                command=0, data=json.dumps(payload).encode("utf-8")
            )
            try:
                async for value in _iter_json_lines(stream):
                    yield value
            finally:
                stream.destroy()

    async def call_duplex(
        self, payload: dict[str, Any], up: AsyncIterable[bytes]
    ) -> AsyncIterator[dict[str, Any]]:
        with self._lost_errors():
            outgoing, incoming = await self.rpc.create_bidirectional_stream(command=0)
            await outgoing.write(json.dumps(payload).encode("utf-8"))

        async def _pump_up() -> None:
            try:
                async for chunk in up:
                    try:
                        await outgoing.write(chunk)
                    except Exception:
                        # The runtime stopped reading; its reply says why.
                        return
            except BaseException:
                outgoing.destroy()
                incoming.destroy()
                raise
            await outgoing.end()

        pump_task = asyncio.ensure_future(_pump_up())
        try:
            with self._lost_errors():
                async for value in _iter_json_lines(incoming):
                    yield value
        finally:
            incoming.destroy()
            if not pump_task.done():
                pump_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await pump_task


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
    return await asyncio.open_unix_connection(address)


# The event loop keeps only weak references to tasks.
_watchers: set[asyncio.Future[None]] = set()


async def _end_with_connection(transport: EndpointTransport, handle: Session) -> None:
    """Ends the handle when its connection ends, so later calls fail in this
    process with `SessionInvalidatedError`. A handle its own `close()` ended
    keeps the reason "closed"."""
    with contextlib.suppress(Exception):
        await transport.rpc.wait()
    handle.transport.end("disconnected")


async def _connect(descriptor: SessionDescriptor, client: str | None) -> Session:
    try:
        reader, writer = await _open_socket(descriptor.address)
    except OSError as err:
        raise EndpointConnectFailedError(
            "unreachable",
            f"nothing accepts connections at {descriptor.address}",
            cause=err,
        ) from err
    transport = EndpointTransport(reader, writer)
    try:
        session = await handshake_as_caller(transport.rpc, descriptor, client)
    except BaseException:
        await transport.close()
        raise
    return _session_on(transport, session)


def _session_on(transport: EndpointTransport, session: ConnectedSession) -> Session:
    """The handle of a session over a connection whose handshake has finished.
    The handle ends with the connection."""
    transport.session_id = session.session_id
    handle = Session(
        transport,
        session.session_id,
        None,
        grant=session.grant,
        disconnect=transport.disconnect,
        runtime_id=session.runtime_id,
    )
    watcher = asyncio.ensure_future(_end_with_connection(transport, handle))
    _watchers.add(watcher)
    watcher.add_done_callback(_watchers.discard)
    return handle


async def connect_session(
    descriptor: str,
    *,
    timeout: float = ENDPOINT_CONNECT_TIMEOUT,
    client: str | None = None,
) -> Session:
    """Connects to a runtime that another process owns and returns the session
    its owner minted the descriptor for, without starting a worker here. The
    handle is the `Session` that `open_session` returns: pass
    `session.transport` to any wrapper or stub. Its calls are limited to the
    grant the owner chose.

    A descriptor works once, within 60 seconds. `session.close()` ends the
    connection, and the runtime closes the session. When the connection ends
    any other way, a call in flight raises `EndpointConnectionLostError` and
    later calls raise `SessionInvalidatedError` (reason "disconnected").

    Raises `EndpointProtocolIncompatibleError` when the descriptor or the
    runtime uses a protocol version this SDK does not speak, or the process at
    the address answers with a message this SDK cannot read ("unreadable"),
    `SessionTokenRejectedError` when the token is unknown, expired or already
    used, and `EndpointConnectFailedError` when nothing listens at the address
    ("unreachable"), the handshake takes longer than `timeout` seconds
    ("timeout"), the runtime holds its maximum number of caller connections
    ("capacity"; recoverable), or the process at the address is not the
    runtime that minted the token ("wrong-runtime")."""
    parsed = parse_session_descriptor(descriptor)
    try:
        return await asyncio.wait_for(_connect(parsed, client), timeout)
    except asyncio.TimeoutError as err:
        raise EndpointConnectFailedError(
            "timeout", f"no session within {timeout:g} s", cause=err
        ) from err


async def mint_session_token(
    transport: Transport,
    *,
    grant: Sequence[str],
    name: str | None = None,
    limits: Mapping[str, int] | None = None,
) -> dict[str, Any]:
    """Issues a descriptor that lets one other process of the same user use
    this runtime as one session, limited to `grant`. `limits` caps the
    session's requests: "maxActiveRequests" running at once and
    "maxQueuedRequests" waiting. Only the owner may call it: pass the client's
    own transport. The result has `descriptor`, `sessionId`, `runtimeId` and
    `expiresAt` (Unix time in milliseconds). The descriptor holds the token:
    hand it over a channel only the caller reads."""
    payload: dict[str, Any] = {"type": "mintSessionToken", "grant": list(grant)}
    if name is not None:
        payload["name"] = name
    if limits is not None:
        payload["limits"] = dict(limits)
    response = await transport.call(payload)
    if response.get("type") != "mintSessionToken":
        raise InvalidResponseError("mintSessionToken")
    return response


__all__ = [
    "ENDPOINT_CLOSE_TIMEOUT",
    "ENDPOINT_CONNECT_TIMEOUT",
    "EndpointTransport",
    "SessionDescriptor",
    "compute_proof",
    "connect_session",
    "derive_token_keys",
    "mint_session_token",
    "parse_session_descriptor",
]
