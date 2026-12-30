"""Typed error hierarchy + RPC error reconstruction.

Mirrors the JS SDK's `client/rpc/rpc-error.ts` and the `QvacErrorBase`
subclasses in `utils/errors-server.ts`. Worker errors arrive in-band as a
JSON envelope:

    {"type": "error", "message": ..., "name"?: ..., "code"?: ...,
     "cause"?: ..., "stack"?: ..., "timestamp"?: ..., "typedFields"?: {...}}

`reconstruct_error()` rebuilds the original typed class for the handful that
carry `typedFields` and have a reconstructor, so `isinstance(err,
ContextOverflowError)` holds across the RPC boundary. Every other worker
error becomes a generic `RPCError` that still carries `name`/`code` so
consumers can branch on the error code without a dedicated class.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from ._generated.error_codes import (
    CLIENT_ERROR_CODES,
    REGISTRY_ERROR_CODES,
    SERVER_ERROR_CODES,
)

# Numeric codes come from the generated registries (contract/error-codes.json,
# the SDK's schemas/sdk-errors-*.ts), so they can't drift from the TS side.
# Only the codes Python references
# are aliased here; the class `name` strings below are the wire identities the
# reconstructor matches on.
_CODES = {**SERVER_ERROR_CODES, **CLIENT_ERROR_CODES, **REGISTRY_ERROR_CODES}

_CODE_CANCEL_FAILED = _CODES["CANCEL_FAILED"]
_CODE_MODEL_LOAD_FAILED = _CODES["MODEL_LOAD_FAILED"]
_CODE_REQUEST_VALIDATION_FAILED = _CODES["REQUEST_VALIDATION_FAILED"]
_CODE_TRANSLATION_FAILED = _CODES["TRANSLATION_FAILED"]
_CODE_TRANSCRIPTION_FAILED = _CODES["TRANSCRIPTION_FAILED"]
_CODE_TEXT_TO_SPEECH_STREAM_FAILED = _CODES["TEXT_TO_SPEECH_STREAM_FAILED"]
_CODE_COMPLETION_FAILED = _CODES["COMPLETION_FAILED"]
_CODE_EMBED_FAILED = _CODES["EMBED_FAILED"]
_CODE_INFERENCE_CANCELLED = _CODES["INFERENCE_CANCELLED"]
_CODE_MODEL_UNLOAD_FAILED = _CODES["MODEL_UNLOAD_FAILED"]
_CODE_REQUEST_ID_CONFLICT = _CODES["REQUEST_ID_CONFLICT"]
_CODE_REQUEST_NOT_FOUND = _CODES["REQUEST_NOT_FOUND"]
_CODE_REQUEST_REJECTED_BY_POLICY = _CODES["REQUEST_REJECTED_BY_POLICY"]
_CODE_DEADLINE_EXCEEDED = _CODES["DEADLINE_EXCEEDED"]
_CODE_CONTEXT_OVERFLOW = _CODES["CONTEXT_OVERFLOW"]
_CODE_DELETE_CACHE_FAILED = _CODES["DELETE_CACHE_FAILED"]
_CODE_INVALID_DELETE_CACHE_PARAMS = _CODES["INVALID_DELETE_CACHE_PARAMS"]
_CODE_MODEL_REGISTRY_QUERY_FAILED = _CODES["QVAC_MODEL_REGISTRY_QUERY_FAILED"]
_CODE_MODEL_REGISTRY_MODEL_NOT_FOUND = _CODES["QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND"]
_CODE_MODEL_REGISTRY_BUSY = _CODES["QVAC_MODEL_REGISTRY_BUSY"]
_CODE_INVALID_RESPONSE_TYPE = _CODES["INVALID_RESPONSE_TYPE"]
_CODE_STREAM_ENDED_WITHOUT_RESPONSE = _CODES["STREAM_ENDED_WITHOUT_RESPONSE"]
_CODE_MODEL_TYPE_REQUIRED = _CODES["MODEL_TYPE_REQUIRED"]
_CODE_SESSION_ID_CONFLICT = _CODES["SESSION_ID_CONFLICT"]
_CODE_SESSION_NOT_OPEN = _CODES["SESSION_NOT_OPEN"]
_CODE_MODEL_LEASED = _CODES["MODEL_LEASED"]
_CODE_OWNER_ONLY = _CODES["OWNER_ONLY"]
_CODE_MODEL_RECONFIGURED = _CODES["MODEL_RECONFIGURED"]
_CODE_CAPABILITY_NOT_GRANTED = _CODES["CAPABILITY_NOT_GRANTED"]
_CODE_SESSION_GRANT_INVALID = _CODES["SESSION_GRANT_INVALID"]
_CODE_ENDPOINT_PROTOCOL_INCOMPATIBLE = _CODES["ENDPOINT_PROTOCOL_INCOMPATIBLE"]
_CODE_SESSION_TOKEN_REJECTED = _CODES["SESSION_TOKEN_REJECTED"]
_CODE_SESSION_ENDPOINT_UNAVAILABLE = _CODES["SESSION_ENDPOINT_UNAVAILABLE"]
_CODE_ENDPOINT_CONNECTION_LOST = _CODES["ENDPOINT_CONNECTION_LOST"]
_CODE_ENDPOINT_CONNECT_FAILED = _CODES["ENDPOINT_CONNECT_FAILED"]
_CODE_SESSION_LIMIT_EXCEEDED = _CODES["SESSION_LIMIT_EXCEEDED"]
_CODE_SESSION_INVALIDATED = _CODES["SESSION_INVALIDATED"]
_CODE_MODEL_HANDLE_INVALIDATED = _CODES["MODEL_HANDLE_INVALIDATED"]
_CODE_MODEL_SRC_TYPE_MISMATCH = _CODES["MODEL_SRC_TYPE_MISMATCH"]
_CODE_SET_CONFIG_FAILED = _CODES["SET_CONFIG_FAILED"]
_CODE_WORKER_CRASHED = _CODES["WORKER_CRASHED"]
_CODE_WORKER_SHUTDOWN = _CODES["WORKER_SHUTDOWN"]
_CODE_WORKER_STARTUP_FAILED = _CODES["WORKER_STARTUP_FAILED"]
_CODE_HF_TOKEN_REQUIRED = _CODES["HF_TOKEN_REQUIRED"]
_CODE_HF_TOKEN_REJECTED = _CODES["HF_TOKEN_REJECTED"]


class QvacError(Exception):
    """Base of every SDK error, whether raised client-side or reconstructed
    from an RPC error envelope.

    Carries the structured fields the JS `QvacErrorBase` serialises: a stable
    SCREAMING_SNAKE_CASE `name`, a numeric `code`, the human `message`, and
    the optional cross-RPC context (`timestamp`, `remote_stack`). A `cause`
    is chained through Python's `__cause__` so tracebacks read naturally.
    """

    name: str
    code: int | None
    timestamp: str | None
    remote_stack: str | None

    def __init__(
        self,
        message: str,
        *,
        name: str | None = None,
        code: int | None = None,
        cause: Any = None,
        timestamp: str | None = None,
        remote_stack: str | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.name = name if name is not None else type(self).__name__
        self.code = code
        self.timestamp = timestamp
        self.remote_stack = remote_stack
        if cause is not None:
            self.__cause__ = (
                cause if isinstance(cause, BaseException) else RuntimeError(str(cause))
            )


class RPCError(QvacError):
    """Fallback wrapper for a worker error with no typed reconstructor.

    `is_qvac_error` mirrors the JS flag: true when the envelope carried both
    a `name` and a `code` (i.e. it originated from a `QvacErrorBase`), so
    code-based predicates keep working even without the concrete class.
    """

    is_qvac_error: bool

    def __init__(self, response: dict[str, Any]) -> None:
        name = response.get("name")
        code = response.get("code")
        self.is_qvac_error = bool(name and code)
        super().__init__(
            str(response.get("message", "")),
            name=name if isinstance(name, str) else "RPCError",
            code=code if isinstance(code, int) else None,
            cause=response.get("cause"),
            timestamp=_opt_str(response, "timestamp"),
            remote_stack=_opt_str(response, "stack"),
        )


# ---- Cross-RPC typed errors (reconstructed by name) ---------------------


class RequestIdConflictError(QvacError):
    def __init__(
        self, request_id: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.request_id = request_id
        super().__init__(
            message or f"Request ID conflict: {request_id}",
            name="REQUEST_ID_CONFLICT",
            code=_CODE_REQUEST_ID_CONFLICT,
            cause=cause,
        )


class RequestNotFoundError(QvacError):
    def __init__(
        self, request_id: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.request_id = request_id
        super().__init__(
            message or f"Request not found: {request_id}",
            name="REQUEST_NOT_FOUND",
            code=_CODE_REQUEST_NOT_FOUND,
            cause=cause,
        )


class RequestRejectedByPolicyError(QvacError):
    def __init__(
        self,
        request_id: str,
        kind: str,
        model_id: str,
        reason: str,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.request_id = request_id
        self.kind = kind
        self.model_id = model_id
        self.reason = reason
        super().__init__(
            message or reason or "Request rejected by policy",
            name="REQUEST_REJECTED_BY_POLICY",
            code=_CODE_REQUEST_REJECTED_BY_POLICY,
            cause=cause,
        )


class DeadlineExceededError(QvacError):
    """A deadline the runtime enforces passed. `boundary` names it: "queue"
    (waiting for an admission slot), "load" (loading a model), "run" (from
    admission to the end) or "idle" (time since the last progress).
    `capability` is the capability contract the limit was configured under;
    it is None for `load_model` and for a plugin handler outside every
    contract."""

    def __init__(
        self,
        request_id: str,
        boundary: str,
        timeout_ms: int,
        capability: str | None = None,
        model_id: str | None = None,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.request_id = request_id
        self.boundary = boundary
        self.timeout_ms = timeout_ms
        self.capability = capability
        self.model_id = model_id
        super().__init__(
            message
            or f'Request "{request_id}" exceeded its {boundary} deadline of {timeout_ms}ms',
            name="DEADLINE_EXCEEDED",
            code=_CODE_DEADLINE_EXCEEDED,
            cause=cause,
        )


class ContextOverflowError(QvacError):
    """Request exceeded the model's context window; fields are present only
    when the worker reported them. `prompt_tokens` is the prompt alone, in
    tokens; `cached_tokens` and `required_tokens` (the figure that failed the
    guard, which can equal the window) share units with `ctx_size`; and
    `ctx_size` is the effective per-request ceiling — the configured total
    divided across slots when `parallel > 1`."""

    def __init__(
        self,
        prompt_tokens: int | None = None,
        ctx_size: int | None = None,
        model_id: str | None = None,
        *,
        cached_tokens: int | None = None,
        required_tokens: int | None = None,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.prompt_tokens = prompt_tokens
        self.ctx_size = ctx_size
        self.model_id = model_id
        self.cached_tokens = cached_tokens
        self.required_tokens = required_tokens
        super().__init__(
            message or "request leaves insufficient context capacity to generate",
            name="CONTEXT_OVERFLOW",
            code=_CODE_CONTEXT_OVERFLOW,
            cause=cause,
        )


# ---- Client-raised errors (from api.py wrappers) ------------------------


class ModelLoadFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "model load failed",
            name="MODEL_LOAD_FAILED",
            code=_CODE_MODEL_LOAD_FAILED,
            cause=cause,
        )


class ModelTypeRequiredError(QvacError):
    def __init__(self, *, cause: Any = None) -> None:
        super().__init__(
            "modelType is required: it could not be inferred from modelSrc",
            name="MODEL_TYPE_REQUIRED",
            code=_CODE_MODEL_TYPE_REQUIRED,
            cause=cause,
        )


class ModelSrcTypeMismatchError(QvacError):
    def __init__(self, inferred: str, resolved: str, *, cause: Any = None) -> None:
        self.inferred = inferred
        self.resolved = resolved
        super().__init__(
            f"modelType {resolved!r} does not match the type inferred "
            f"from modelSrc ({inferred!r})",
            name="MODEL_SRC_TYPE_MISMATCH",
            code=_CODE_MODEL_SRC_TYPE_MISMATCH,
            cause=cause,
        )


class TranslationFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "translation failed",
            name="TRANSLATION_FAILED",
            code=_CODE_TRANSLATION_FAILED,
            cause=cause,
        )


class CompletionFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "completion failed",
            name="COMPLETION_FAILED",
            code=_CODE_COMPLETION_FAILED,
            cause=cause,
        )


class EmbedFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "embed failed",
            name="EMBED_FAILED",
            code=_CODE_EMBED_FAILED,
            cause=cause,
        )


class InferenceCancelledError(QvacError):
    """A long-running inference was cancelled mid-flight. `final`-style
    aggregates reject with this so a cancelled run can't be mistaken for a
    successful one; the partial fields carry whatever the aggregator
    accumulated up to the cancel point (mirrors the JS class)."""

    def __init__(
        self,
        request_id: str,
        *,
        partial_text: str | None = None,
        partial_tool_calls: Any = None,
        partial_stats: Any = None,
        cause: Any = None,
    ) -> None:
        self.request_id = request_id
        self.partial_text = partial_text
        self.partial_tool_calls = partial_tool_calls
        self.partial_stats = partial_stats
        super().__init__(
            f"inference cancelled: {request_id}",
            name="INFERENCE_CANCELLED",
            code=_CODE_INFERENCE_CANCELLED,
            cause=cause,
        )


class TranscriptionFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "transcription failed",
            name="TRANSCRIPTION_FAILED",
            code=_CODE_TRANSCRIPTION_FAILED,
            cause=cause,
        )


class TextToSpeechStreamFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "text-to-speech stream failed",
            name="TEXT_TO_SPEECH_STREAM_FAILED",
            code=_CODE_TEXT_TO_SPEECH_STREAM_FAILED,
            cause=cause,
        )


class StreamEndedError(QvacError):
    def __init__(self, *, cause: Any = None) -> None:
        super().__init__(
            "stream ended without a terminal response",
            name="STREAM_ENDED_WITHOUT_RESPONSE",
            code=_CODE_STREAM_ENDED_WITHOUT_RESPONSE,
            cause=cause,
        )


class RequestValidationError(QvacError):
    """A request refused before it reaches the worker.

    JS validates client parameters against a strict schema, so an unknown key
    -- a config field that was removed, or one misspelled -- is refused with
    REQUEST_VALIDATION_FAILED rather than silently dropped. Pydantic ignores
    unknown keys by default, so without this the same call loads a model whose
    configuration is not what the caller asked for.
    """

    def __init__(self, message: str, *, cause: Any = None) -> None:
        super().__init__(
            message,
            name="REQUEST_VALIDATION_FAILED",
            code=_CODE_REQUEST_VALIDATION_FAILED,
            cause=cause,
        )


class InvalidResponseError(QvacError):
    def __init__(self, expected: str, *, cause: Any = None) -> None:
        self.expected = expected
        super().__init__(
            f"invalid response type: expected {expected!r}",
            name="INVALID_RESPONSE_TYPE",
            code=_CODE_INVALID_RESPONSE_TYPE,
            cause=cause,
        )


class CancelFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "cancel failed",
            name="CANCEL_FAILED",
            code=_CODE_CANCEL_FAILED,
            cause=cause,
        )


class ModelUnloadFailedError(QvacError):
    def __init__(self, model_id: str, *, cause: Any = None) -> None:
        self.model_id = model_id
        super().__init__(
            f"failed to unload model {model_id!r}",
            name="MODEL_UNLOAD_FAILED",
            code=_CODE_MODEL_UNLOAD_FAILED,
            cause=cause,
        )


class ModelRegistryQueryFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "model registry query failed",
            name="QVAC_MODEL_REGISTRY_QUERY_FAILED",
            code=_CODE_MODEL_REGISTRY_QUERY_FAILED,
            cause=cause,
        )


class ModelRegistryModelNotFoundError(QvacError):
    def __init__(
        self,
        registry_source: str,
        registry_path: str,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.registry_source = registry_source
        self.registry_path = registry_path
        super().__init__(
            message
            or f"QVAC model registry has no model at {registry_source}/{registry_path}",
            name="QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND",
            code=_CODE_MODEL_REGISTRY_MODEL_NOT_FOUND,
            cause=cause,
        )


class ModelRegistryBusyError(QvacError):
    """Deprecated: no longer raised, since each app has its own registry
    store. Kept so code that catches it still runs.

    Another QVAC process kept the model registry longer than the call waits.

    ``holder`` is ``"legacy"`` when that process runs an older SDK, which keeps
    the registry until it exits, and ``"current"`` when it will hand the
    registry over once its own registry work ends.
    """

    def __init__(
        self,
        holder: str,
        waited_ms: int,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.holder = holder
        self.waited_ms = waited_ms
        super().__init__(
            message or "another QVAC process is using the model registry",
            name="QVAC_MODEL_REGISTRY_BUSY",
            code=_CODE_MODEL_REGISTRY_BUSY,
            cause=cause,
        )


class InvalidDeleteCacheParamsError(QvacError):
    def __init__(self, *, cause: Any = None) -> None:
        super().__init__(
            "deleteCache needs all=True, auto=True, kv_cache_key or model_src",
            name="INVALID_DELETE_CACHE_PARAMS",
            code=_CODE_INVALID_DELETE_CACHE_PARAMS,
            cause=cause,
        )


class DeleteCacheFailedError(QvacError):
    def __init__(self, message: Any = None, *, cause: Any = None) -> None:
        super().__init__(
            str(message) if message else "delete cache failed",
            name="DELETE_CACHE_FAILED",
            code=_CODE_DELETE_CACHE_FAILED,
            cause=cause,
        )


class SessionIdConflictError(QvacError):
    """The worker already has a session with the id the client minted."""

    def __init__(
        self, session_id: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.session_id = session_id
        super().__init__(
            message or f'Session id "{session_id}" is already open',
            name="SESSION_ID_CONFLICT",
            code=_CODE_SESSION_ID_CONFLICT,
            cause=cause,
        )


class SessionNotOpenError(QvacError):
    """A request named a session the worker does not have open."""

    def __init__(
        self, session_id: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.session_id = session_id
        super().__init__(
            message or f'Session "{session_id}" is not open',
            name="SESSION_NOT_OPEN",
            code=_CODE_SESSION_NOT_OPEN,
            cause=cause,
        )


class ModelLeasedError(QvacError):
    """A config reload on a model another session holds a lease on."""

    def __init__(
        self,
        model_id: str,
        lease_count: int,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.model_id = model_id
        self.lease_count = lease_count
        super().__init__(
            message
            or (
                f'Model "{model_id}" is held by {lease_count} other session(s); '
                "it cannot be reconfigured while another session uses it"
            ),
            name="MODEL_LEASED",
            code=_CODE_MODEL_LEASED,
            cause=cause,
        )


class OwnerOnlyError(QvacError):
    """An operation reserved for the runtime owner was called through a session."""

    def __init__(
        self,
        operation: str,
        session_id: str,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.operation = operation
        self.session_id = session_id
        super().__init__(
            message
            or (
                f'Operation "{operation}" is reserved for the runtime owner; '
                f'session "{session_id}" cannot call it'
            ),
            name="OWNER_ONLY",
            code=_CODE_OWNER_ONLY,
            cause=cause,
        )


class CapabilityNotGrantedError(QvacError):
    """A session with a grant called an operation the grant does not cover.

    `required` is the permission the call needs, or None for a plugin handler
    that no capability contract of its plugin lists, which no grant can cover.
    """

    def __init__(
        self,
        operation: str,
        session_id: str,
        required: str | None,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.operation = operation
        self.session_id = session_id
        self.required = required
        reason = (
            "no capability contract lists it, so no grant covers it"
            if required is None
            else f'it needs the permission "{required}"'
        )
        super().__init__(
            message or f'Session "{session_id}" may not call "{operation}": {reason}',
            name="CAPABILITY_NOT_GRANTED",
            code=_CODE_CAPABILITY_NOT_GRANTED,
            cause=cause,
        )


class SessionGrantInvalidError(QvacError):
    """An open_session whose grant names a permission the worker does not have."""

    def __init__(
        self,
        session_id: str,
        permission: str,
        details: str,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.session_id = session_id
        self.permission = permission
        self.details = details
        super().__init__(
            message
            or f'Session "{session_id}" was not opened: its grant is invalid: {details}',
            name="SESSION_GRANT_INVALID",
            code=_CODE_SESSION_GRANT_INVALID,
            cause=cause,
        )


# ---- Runtime endpoint ----
#
# `recoverable` tells a caller whether trying again can succeed without a new
# session token. It says nothing about whether an interrupted request is safe
# to send again.


class EndpointProtocolIncompatibleError(QvacError):
    """A descriptor or a runtime that uses a protocol version this SDK does
    not speak. `offered` is what the other side named."""

    recoverable = False

    def __init__(
        self,
        offered: str,
        supported: list[int],
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.offered = offered
        self.supported = supported
        super().__init__(
            message
            or (
                f"Runtime endpoint protocol {offered} is not supported; "
                f"this side supports {', '.join(str(v) for v in supported)}"
            ),
            name="ENDPOINT_PROTOCOL_INCOMPATIBLE",
            code=_CODE_ENDPOINT_PROTOCOL_INCOMPATIBLE,
            cause=cause,
        )


class SessionTokenRejectedError(QvacError):
    """The runtime does not accept the token: unknown, expired, already used,
    or a proof made without it. The cases are not told apart."""

    recoverable = False

    def __init__(self, *, cause: Any = None, message: str | None = None) -> None:
        super().__init__(
            message or "The session token is unknown, expired or already used",
            name="SESSION_TOKEN_REJECTED",
            code=_CODE_SESSION_TOKEN_REJECTED,
            cause=cause,
        )


class SessionEndpointUnavailableError(QvacError):
    """The runtime could not open the listener that accepts session connections."""

    def __init__(
        self, details: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.details = details
        super().__init__(
            message or f"The runtime cannot accept session connections: {details}",
            name="SESSION_ENDPOINT_UNAVAILABLE",
            code=_CODE_SESSION_ENDPOINT_UNAVAILABLE,
            cause=cause,
        )


class EndpointConnectionLostError(QvacError):
    """The connection of a session to a runtime in another process ended; the
    runtime dropped the session with it."""

    recoverable = False

    def __init__(self, session_id: str, *, cause: Any = None) -> None:
        self.session_id = session_id
        super().__init__(
            f'The connection of session "{session_id}" to the runtime ended; '
            "the session is gone",
            name="ENDPOINT_CONNECTION_LOST",
            code=_CODE_ENDPOINT_CONNECTION_LOST,
            cause=cause,
        )


class EndpointConnectFailedError(QvacError):
    """Connecting failed. `reason` is "timeout" (the handshake did not finish
    in time; recoverable), "capacity" (the runtime holds its maximum number
    of caller connections; recoverable), "unreachable" (nothing listens at
    the address, or the connection closed during the handshake) or
    "wrong-runtime" (the process at the address did not prove that it holds
    the token)."""

    def __init__(self, reason: str, details: str, *, cause: Any = None) -> None:
        self.reason = reason
        self.recoverable = reason in ("timeout", "capacity")
        super().__init__(
            f"Could not connect to the runtime ({reason}): {details}",
            name="ENDPOINT_CONNECT_FAILED",
            code=_CODE_ENDPOINT_CONNECT_FAILED,
            cause=cause,
        )


class HuggingFaceTokenRequiredError(QvacError):
    """Hugging Face refused a file and the runtime has no access token: the
    repository is gated or private, or does not exist. The runtime's owner
    sets one with `set_hugging_face_token`."""

    def __init__(
        self,
        url: str,
        http_status: int,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.url = url
        self.http_status = http_status
        super().__init__(
            message
            or f"Hugging Face refused {url} with HTTP {http_status} and no access "
            "token is set",
            name="HF_TOKEN_REQUIRED",
            code=_CODE_HF_TOKEN_REQUIRED,
            cause=cause,
        )


class HuggingFaceTokenRejectedError(QvacError):
    """Hugging Face refused a file although the runtime sent its access
    token: the token is not valid or has no access to the repository."""

    def __init__(
        self,
        url: str,
        http_status: int,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.url = url
        self.http_status = http_status
        super().__init__(
            message
            or f"Hugging Face refused {url} with HTTP {http_status} although the "
            "access token was sent",
            name="HF_TOKEN_REJECTED",
            code=_CODE_HF_TOKEN_REJECTED,
            cause=cause,
        )


class SessionLimitExceededError(QvacError):
    """A session's request would have to wait and the session may not queue
    another one. A request waits when the session has "maxActiveRequests"
    active or when the model it needs is busy with other requests. `limit` is
    "maxActiveRequests" or "maxQueuedRequests" and `value` its setting. The
    request was refused before it started; trying again can succeed once one of
    the session's requests has ended or the model has a free slot."""

    recoverable = True

    def __init__(
        self,
        session_id: str,
        limit: str,
        value: int,
        *,
        cause: Any = None,
        message: str | None = None,
    ) -> None:
        self.session_id = session_id
        self.limit = limit
        self.value = value
        super().__init__(
            message
            or f'Session "{session_id}" cannot start another request now: {limit} is {value}',
            name="SESSION_LIMIT_EXCEEDED",
            code=_CODE_SESSION_LIMIT_EXCEEDED,
            cause=cause,
        )


class ModelReconfiguredError(QvacError):
    """A load whose configuration names a model that a reload has since
    reconfigured, from a session that holds no lease on it."""

    def __init__(
        self, model_id: str, *, cause: Any = None, message: str | None = None
    ) -> None:
        self.model_id = model_id
        super().__init__(
            message
            or (
                f'Model "{model_id}" was reconfigured after it was loaded and no '
                "longer has the configuration this load asks for; load it again "
                "once it is unloaded"
            ),
            name="MODEL_RECONFIGURED",
            code=_CODE_MODEL_RECONFIGURED,
            cause=cause,
        )


class SessionInvalidatedError(QvacError):
    """A call on a `Session` after it was closed or its runtime was shut down.
    Raised locally, before any wire traffic."""

    def __init__(self, session_id: str, reason: str, *, cause: Any = None) -> None:
        self.session_id = session_id
        self.reason = reason
        super().__init__(
            f'Session "{session_id}" is no longer usable ({reason}); open a new session',
            name="SESSION_INVALIDATED",
            code=_CODE_SESSION_INVALIDATED,
            cause=cause,
        )


OWNER_HANDLE_ID = "owner"
"""The owner's `session_id` in `ModelHandleInvalidatedError`. It never goes on
the wire."""


class ModelHandleInvalidatedError(QvacError):
    """A model id that a now-invalid `Session` loaded, or that the owner loaded
    on a runtime that has since stopped (`session_id` is `OWNER_HANDLE_ID`);
    the model went with it."""

    def __init__(self, model_id: str, session_id: str, *, cause: Any = None) -> None:
        self.model_id = model_id
        self.session_id = session_id
        super().__init__(
            (
                f'Model "{model_id}" was loaded on a runtime that has stopped; '
                "load it again"
                if session_id == OWNER_HANDLE_ID
                else f'Model "{model_id}" was held by session "{session_id}", '
                "which is no longer usable; load it again through a new session"
            ),
            name="MODEL_HANDLE_INVALIDATED",
            code=_CODE_MODEL_HANDLE_INVALIDATED,
            cause=cause,
        )


class InvalidCancelParamsError(QvacError):
    """cancel() was called with neither request_id nor model_id. JS forbids
    this at compile time via its CancelClientInput union; Python guards it at
    runtime, as a QvacError so `except QvacError` catches it like every other
    client-raised error. No wire code -- there is no contract counterpart."""

    def __init__(self, *, cause: Any = None) -> None:
        super().__init__(
            "cancel needs either request_id or model_id",
            name="INVALID_CANCEL_PARAMS",
            cause=cause,
        )


# ---- Worker lifecycle errors (raised by the transport) -------------------


class SetConfigFailedError(QvacError):
    """The worker rejected the home folder or config sent when it started."""

    def __init__(self, details: str | None = None, *, cause: Any = None) -> None:
        super().__init__(
            f"Failed to set config: {details}" if details else "Failed to set config",
            name="SET_CONFIG_FAILED",
            code=_CODE_SET_CONFIG_FAILED,
            cause=cause,
        )


class WorkerStartupError(QvacError):
    """The worker failed to start, or did not finish starting within the
    timeout. `exit_code` and `signal` are set when it exited without a reason."""

    def __init__(
        self,
        details: str,
        *,
        timed_out: bool = False,
        exit_code: int | None = None,
        signal: str | None = None,
        cause: Any = None,
    ) -> None:
        self.timed_out = timed_out
        self.exit_code = exit_code
        self.signal = signal
        super().__init__(
            details,
            name="WORKER_STARTUP_FAILED",
            code=_CODE_WORKER_STARTUP_FAILED,
            cause=cause,
        )


class WorkerCrashedError(QvacError):
    """The worker exited while calls were in flight. The SDK starts another and
    restores what was loaded, unless the config sets `recovery` to "manual".
    `recoverable` is False when it stopped after repeated crashes, and for a
    worker that was told to stop, as by Ctrl-C; loading a model starts over."""

    def __init__(
        self,
        exit_code: int | None = None,
        signal: str | None = None,
        *,
        recoverable: bool = True,
        cause: Any = None,
    ) -> None:
        self.exit_code = exit_code
        self.signal = signal
        self.recoverable = recoverable
        super().__init__(
            f"Bare worker exited mid-request (code={exit_code}, signal={signal})"
            " — in-flight calls were aborted",
            name="WORKER_CRASHED",
            code=_CODE_WORKER_CRASHED,
            cause=cause,
        )


class WorkerShutdownError(QvacError):
    """The client was closed while a call was in flight."""

    def __init__(self, *, cause: Any = None) -> None:
        super().__init__(
            "SDK is shutting down — in-flight RPC call aborted",
            name="WORKER_SHUTDOWN",
            code=_CODE_WORKER_SHUTDOWN,
            cause=cause,
        )


# ---- Reconstruction ------------------------------------------------------


def _typed_fields(response: dict[str, Any]) -> dict[str, Any]:
    fields = response.get("typedFields")
    return fields if isinstance(fields, dict) else {}


def _str_field(fields: dict[str, Any], key: str, fallback: str = "") -> str:
    value = fields.get(key)
    return value if isinstance(value, str) else fallback


def _opt_num_field(fields: dict[str, Any], key: str) -> int | None:
    value = fields.get(key)
    return (
        int(value)
        if isinstance(value, (int, float)) and not isinstance(value, bool)
        else None
    )


def _opt_str_field(fields: dict[str, Any], key: str) -> str | None:
    value = fields.get(key)
    return value if isinstance(value, str) and value else None


def _opt_str(response: dict[str, Any], key: str) -> str | None:
    value = response.get(key)
    return value if isinstance(value, str) and value else None


def _reconstruct_request_id_conflict(response: dict[str, Any]) -> QvacError:
    return RequestIdConflictError(
        _str_field(_typed_fields(response), "requestId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_request_not_found(response: dict[str, Any]) -> QvacError:
    return RequestNotFoundError(
        _str_field(_typed_fields(response), "requestId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_registry_busy(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return ModelRegistryBusyError(
        "legacy" if _str_field(fields, "holder") == "legacy" else "current",
        _opt_num_field(fields, "waitedMs") or 0,
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_registry_model_not_found(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return ModelRegistryModelNotFoundError(
        _str_field(fields, "registrySource"),
        _str_field(fields, "registryPath"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_request_rejected(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return RequestRejectedByPolicyError(
        _str_field(fields, "requestId"),
        _str_field(fields, "kind"),
        _str_field(fields, "modelId"),
        _str_field(fields, "reason", str(response.get("message", ""))),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_deadline_exceeded(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return DeadlineExceededError(
        _str_field(fields, "requestId"),
        _str_field(fields, "boundary", "run"),
        _opt_num_field(fields, "timeoutMs") or 0,
        _opt_str_field(fields, "capability"),
        _opt_str_field(fields, "modelId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_context_overflow(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return ContextOverflowError(
        _opt_num_field(fields, "promptTokens"),
        _opt_num_field(fields, "ctxSize"),
        _opt_str_field(fields, "modelId"),
        cached_tokens=_opt_num_field(fields, "cachedTokens"),
        required_tokens=_opt_num_field(fields, "requiredTokens"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_translation_failed(response: dict[str, Any]) -> QvacError:
    # Source-language auto-detection now runs in the worker, so the
    # undetermined-language failure crosses the RPC boundary and must
    # reconstruct as the typed class rather than falling through to RPCError.
    return TranslationFailedError(
        _opt_str(response, "message"),
        cause=response.get("cause"),
    )


def _reconstruct_inference_cancelled(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    partial = fields.get("partial")
    if not isinstance(partial, dict):
        partial = {}
    return InferenceCancelledError(
        _str_field(fields, "requestId"),
        partial_text=_opt_str(partial, "text"),
        partial_tool_calls=partial.get("toolCalls"),
        partial_stats=partial.get("stats"),
        cause=response.get("cause"),
    )


def _reconstruct_session_id_conflict(response: dict[str, Any]) -> QvacError:
    return SessionIdConflictError(
        _str_field(_typed_fields(response), "sessionId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_session_not_open(response: dict[str, Any]) -> QvacError:
    return SessionNotOpenError(
        _str_field(_typed_fields(response), "sessionId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_model_leased(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return ModelLeasedError(
        _str_field(fields, "modelId"),
        _opt_num_field(fields, "leaseCount") or 0,
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_owner_only(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return OwnerOnlyError(
        _str_field(fields, "operation"),
        _str_field(fields, "sessionId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_capability_not_granted(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return CapabilityNotGrantedError(
        _str_field(fields, "operation"),
        _str_field(fields, "sessionId"),
        _opt_str_field(fields, "required"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_session_grant_invalid(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return SessionGrantInvalidError(
        _str_field(fields, "sessionId"),
        _str_field(fields, "permission"),
        _str_field(fields, "details"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_endpoint_protocol_incompatible(
    response: dict[str, Any],
) -> QvacError:
    fields = _typed_fields(response)
    supported = fields.get("supported")
    return EndpointProtocolIncompatibleError(
        _str_field(fields, "offered") or "unknown",
        (
            [v for v in supported if isinstance(v, int)]
            if isinstance(supported, list)
            else []
        ),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_session_token_rejected(response: dict[str, Any]) -> QvacError:
    return SessionTokenRejectedError(
        cause=response.get("cause"), message=_opt_str(response, "message")
    )


def _reconstruct_endpoint_connect_failed(response: dict[str, Any]) -> QvacError:
    reason = _typed_fields(response).get("reason")
    return EndpointConnectFailedError(
        reason if isinstance(reason, str) else "unreachable",
        "the runtime refused the connection",
        cause=response.get("cause"),
    )


def _reconstruct_session_endpoint_unavailable(
    response: dict[str, Any],
) -> QvacError:
    return SessionEndpointUnavailableError(
        _str_field(_typed_fields(response), "details"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_session_limit_exceeded(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return SessionLimitExceededError(
        _str_field(fields, "sessionId"),
        _str_field(fields, "limit"),
        _opt_num_field(fields, "value") or 0,
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_model_reconfigured(response: dict[str, Any]) -> QvacError:
    return ModelReconfiguredError(
        _str_field(_typed_fields(response), "modelId"),
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_hf_token_required(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return HuggingFaceTokenRequiredError(
        _str_field(fields, "url"),
        _opt_num_field(fields, "httpStatus") or 0,
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


def _reconstruct_hf_token_rejected(response: dict[str, Any]) -> QvacError:
    fields = _typed_fields(response)
    return HuggingFaceTokenRejectedError(
        _str_field(fields, "url"),
        _opt_num_field(fields, "httpStatus") or 0,
        cause=response.get("cause"),
        message=_opt_str(response, "message"),
    )


_RECONSTRUCTORS: dict[str, Callable[[dict[str, Any]], QvacError]] = {
    "HF_TOKEN_REQUIRED": _reconstruct_hf_token_required,
    "HF_TOKEN_REJECTED": _reconstruct_hf_token_rejected,
    "SESSION_ID_CONFLICT": _reconstruct_session_id_conflict,
    "SESSION_NOT_OPEN": _reconstruct_session_not_open,
    "MODEL_LEASED": _reconstruct_model_leased,
    "OWNER_ONLY": _reconstruct_owner_only,
    "CAPABILITY_NOT_GRANTED": _reconstruct_capability_not_granted,
    "SESSION_GRANT_INVALID": _reconstruct_session_grant_invalid,
    "ENDPOINT_PROTOCOL_INCOMPATIBLE": _reconstruct_endpoint_protocol_incompatible,
    "SESSION_TOKEN_REJECTED": _reconstruct_session_token_rejected,
    "ENDPOINT_CONNECT_FAILED": _reconstruct_endpoint_connect_failed,
    "SESSION_ENDPOINT_UNAVAILABLE": _reconstruct_session_endpoint_unavailable,
    "SESSION_LIMIT_EXCEEDED": _reconstruct_session_limit_exceeded,
    "MODEL_RECONFIGURED": _reconstruct_model_reconfigured,
    "INFERENCE_CANCELLED": _reconstruct_inference_cancelled,
    "REQUEST_ID_CONFLICT": _reconstruct_request_id_conflict,
    "REQUEST_NOT_FOUND": _reconstruct_request_not_found,
    "REQUEST_REJECTED_BY_POLICY": _reconstruct_request_rejected,
    "DEADLINE_EXCEEDED": _reconstruct_deadline_exceeded,
    "CONTEXT_OVERFLOW": _reconstruct_context_overflow,
    "QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND": _reconstruct_registry_model_not_found,
    "QVAC_MODEL_REGISTRY_BUSY": _reconstruct_registry_busy,
    "TRANSLATION_FAILED": _reconstruct_translation_failed,
}


def _attach_remote_context(err: QvacError, response: dict[str, Any]) -> QvacError:
    stack = _opt_str(response, "stack")
    if stack:
        err.remote_stack = stack
    timestamp = _opt_str(response, "timestamp")
    if timestamp:
        err.timestamp = timestamp
    return err


def reconstruct_error(response: dict[str, Any]) -> QvacError:
    """Rebuild the original server-thrown typed error from its envelope so
    `isinstance(err, RequestRejectedByPolicyError)` works across RPC. Unknown
    names fall through to `RPCError`, which preserves name/code/message."""
    name = response.get("name")
    reconstructor = _RECONSTRUCTORS.get(name) if isinstance(name, str) else None
    if reconstructor is None:
        return RPCError(response)
    try:
        return _attach_remote_context(reconstructor(response), response)
    except Exception:
        # A reconstructor should coerce missing fields to defaults, so this
        # is the edge case (e.g. a future class with a new required field
        # against an older worker). Surface the original error via RPCError
        # rather than let a reconstruction bug mask it.
        return RPCError(response)


__all__ = [
    "QvacError",
    "RPCError",
    "RequestIdConflictError",
    "RequestNotFoundError",
    "RequestRejectedByPolicyError",
    "DeadlineExceededError",
    "ContextOverflowError",
    "CancelFailedError",
    "ModelLoadFailedError",
    "ModelTypeRequiredError",
    "ModelSrcTypeMismatchError",
    "TranslationFailedError",
    "TranscriptionFailedError",
    "TextToSpeechStreamFailedError",
    "CompletionFailedError",
    "EmbedFailedError",
    "InferenceCancelledError",
    "StreamEndedError",
    "InvalidResponseError",
    "RequestValidationError",
    "ModelUnloadFailedError",
    "ModelRegistryQueryFailedError",
    "ModelRegistryModelNotFoundError",
    "ModelRegistryBusyError",
    "InvalidDeleteCacheParamsError",
    "InvalidCancelParamsError",
    "DeleteCacheFailedError",
    "SetConfigFailedError",
    "WorkerStartupError",
    "WorkerCrashedError",
    "WorkerShutdownError",
    "SessionIdConflictError",
    "SessionNotOpenError",
    "ModelLeasedError",
    "ModelReconfiguredError",
    "OwnerOnlyError",
    "CapabilityNotGrantedError",
    "SessionGrantInvalidError",
    "EndpointProtocolIncompatibleError",
    "SessionTokenRejectedError",
    "SessionEndpointUnavailableError",
    "EndpointConnectionLostError",
    "EndpointConnectFailedError",
    "SessionLimitExceededError",
    "HuggingFaceTokenRequiredError",
    "HuggingFaceTokenRejectedError",
    "SessionInvalidatedError",
    "ModelHandleInvalidatedError",
    "reconstruct_error",
]
