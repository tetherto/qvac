"""Unit tests for tetherto.qvac_sdk.errors: envelope reconstruction and the class
hierarchy. Mirrors the JS SDK's rpc-error-reconstruct.test.ts coverage."""

from __future__ import annotations

import pytest

from tetherto.qvac_sdk.errors import (
    ContextOverflowError,
    ModelRegistryBusyError,
    ModelRegistryModelNotFoundError,
    QvacError,
    RequestIdConflictError,
    RequestNotFoundError,
    RequestRejectedByPolicyError,
    RPCError,
    reconstruct_error,
)


def _envelope(**overrides):
    base = {"type": "error", "message": "boom"}
    base.update(overrides)
    return base


def test_unknown_name_falls_through_to_rpc_error():
    err = reconstruct_error(_envelope(name="SOMETHING_NEW", code=59999))
    assert isinstance(err, RPCError)
    assert isinstance(err, QvacError)
    assert err.name == "SOMETHING_NEW"
    assert err.code == 59999
    assert err.is_qvac_error
    assert str(err) == "boom"


def test_nameless_envelope_is_not_flagged_qvac():
    err = reconstruct_error(_envelope())
    assert isinstance(err, RPCError)
    assert err.name == "RPCError"
    assert err.code is None
    assert not err.is_qvac_error


def test_request_id_conflict_reconstructs_with_typed_fields():
    err = reconstruct_error(
        _envelope(name="REQUEST_ID_CONFLICT", typedFields={"requestId": "req-7"})
    )
    assert isinstance(err, RequestIdConflictError)
    assert err.request_id == "req-7"
    assert err.name == "REQUEST_ID_CONFLICT"


def test_request_not_found_reconstructs():
    err = reconstruct_error(
        _envelope(name="REQUEST_NOT_FOUND", typedFields={"requestId": "req-9"})
    )
    assert isinstance(err, RequestNotFoundError)
    assert err.request_id == "req-9"


def test_registry_model_not_found_reconstructs():
    err = reconstruct_error(
        _envelope(
            name="QVAC_MODEL_REGISTRY_MODEL_NOT_FOUND",
            typedFields={"registrySource": "hf", "registryPath": "org/m.gguf"},
        )
    )
    assert isinstance(err, ModelRegistryModelNotFoundError)
    assert err.registry_source == "hf"
    assert err.registry_path == "org/m.gguf"


def test_registry_busy_reconstructs():
    err = reconstruct_error(
        _envelope(
            name="QVAC_MODEL_REGISTRY_BUSY",
            code=53952,
            typedFields={"holder": "legacy", "waitedMs": 30000},
        )
    )
    assert isinstance(err, ModelRegistryBusyError)
    assert err.holder == "legacy"
    assert err.waited_ms == 30000
    assert err.code == 53952


def test_request_rejected_by_policy_reconstructs_all_fields():
    err = reconstruct_error(
        _envelope(
            name="REQUEST_REJECTED_BY_POLICY",
            typedFields={
                "requestId": "req-1",
                "kind": "completion",
                "modelId": "m-1",
                "reason": "queue full",
            },
        )
    )
    assert isinstance(err, RequestRejectedByPolicyError)
    assert (err.request_id, err.kind, err.model_id, err.reason) == (
        "req-1",
        "completion",
        "m-1",
        "queue full",
    )


def test_context_overflow_reconstructs_optional_numbers():
    err = reconstruct_error(
        _envelope(
            name="CONTEXT_OVERFLOW",
            message="prompt exceeds the model's context window",
            typedFields={"promptTokens": 4096, "ctxSize": 2048, "modelId": "m-2"},
        )
    )
    assert isinstance(err, ContextOverflowError)
    assert err.prompt_tokens == 4096
    assert err.ctx_size == 2048
    assert err.model_id == "m-2"
    assert "context window" in str(err)


def test_context_overflow_reconstructs_warm_cache_fields():
    err = reconstruct_error(
        _envelope(
            name="CONTEXT_OVERFLOW",
            typedFields={
                "promptTokens": 31,
                "cachedTokens": 8170,
                "requiredTokens": 8201,
                "ctxSize": 8192,
                "modelId": "m-2",
            },
        )
    )
    assert isinstance(err, ContextOverflowError)
    assert err.prompt_tokens == 31
    assert err.cached_tokens == 8170
    assert err.required_tokens == 8201
    assert err.ctx_size == 8192


def test_context_overflow_direct_default_is_equality_neutral():
    # The guards trigger at equality, so the default must not say "exceeds".
    err = ContextOverflowError(ctx_size=512, required_tokens=512)
    assert "exceeds" not in str(err)
    assert err.required_tokens == 512
    assert err.ctx_size == 512


def test_context_overflow_direct_warm_fields_are_kept():
    err = ContextOverflowError(
        31, 8192, "m-1", cached_tokens=8170, required_tokens=8201
    )
    assert err.cached_tokens == 8170
    assert err.required_tokens == 8201
    assert err.prompt_tokens == 31


def test_context_overflow_tolerates_missing_typed_fields():
    # Older workers ship no typedFields at all; reconstruction must not
    # blow up or mask the original error.
    err = reconstruct_error(_envelope(name="CONTEXT_OVERFLOW"))
    assert isinstance(err, ContextOverflowError)
    assert err.prompt_tokens is None
    assert err.ctx_size is None
    assert err.model_id is None


def test_remote_stack_and_timestamp_attach_to_reconstructed_error():
    err = reconstruct_error(
        _envelope(
            name="REQUEST_NOT_FOUND",
            typedFields={"requestId": "r"},
            stack="Error: boom\n    at worker.js:1",
            timestamp="2026-07-17T00:00:00.000Z",
        )
    )
    assert err.remote_stack is not None
    assert "worker.js" in err.remote_stack
    assert err.timestamp == "2026-07-17T00:00:00.000Z"


def test_rpc_error_carries_remote_context_too():
    err = reconstruct_error(
        _envelope(stack="trace", timestamp="2026-07-17T00:00:00.000Z")
    )
    assert err.remote_stack == "trace"
    assert err.timestamp == "2026-07-17T00:00:00.000Z"


def test_cause_is_chained_as___cause__():
    err = reconstruct_error(_envelope(name="REQUEST_NOT_FOUND", cause="disk on fire"))
    assert isinstance(err.__cause__, BaseException)
    assert "disk on fire" in str(err.__cause__)


def test_boolean_typed_field_is_not_a_number():
    # bool is an int subclass; a stray true must not become promptTokens=1.
    err = reconstruct_error(
        _envelope(name="CONTEXT_OVERFLOW", typedFields={"promptTokens": True})
    )
    assert isinstance(err, ContextOverflowError)
    assert err.prompt_tokens is None


def test_api_errors_are_qvac_errors():
    from tetherto.qvac_sdk.errors import (
        CancelFailedError,
        DeleteCacheFailedError,
        InvalidDeleteCacheParamsError,
        ModelRegistryQueryFailedError,
        ModelUnloadFailedError,
    )

    assert issubclass(CancelFailedError, QvacError)
    assert issubclass(ModelUnloadFailedError, QvacError)
    assert issubclass(ModelRegistryQueryFailedError, QvacError)
    assert issubclass(InvalidDeleteCacheParamsError, QvacError)
    assert issubclass(DeleteCacheFailedError, QvacError)

    unload = ModelUnloadFailedError("m-3")
    assert unload.model_id == "m-3"
    assert unload.code == 52400
    assert "m-3" in str(unload)


def test_flat_reexports_the_same_error_classes():
    # The flat `tetherto.qvac_sdk` surface re-exports the same class objects as
    # `tetherto.qvac_sdk.errors`; identity must hold so except-clauses catch regardless of
    # import path.
    from tetherto.qvac_sdk import CancelFailedError, ModelUnloadFailedError, errors

    assert CancelFailedError is errors.CancelFailedError
    assert ModelUnloadFailedError is errors.ModelUnloadFailedError


def test_reconstructor_names_are_known_sdk_error_codes():
    # Every RPC-boundary reconstructor keys on a wire error NAME; each must be a
    # real SDK error-code name (from the generated registry), so a rename on the
    # TS side can't leave a reconstructor keyed on a name the worker never sends.
    from tetherto.qvac_sdk._generated.error_codes import (
        CLIENT_ERROR_CODES,
        REGISTRY_ERROR_CODES,
        SERVER_ERROR_CODES,
    )
    from tetherto.qvac_sdk.errors import _RECONSTRUCTORS

    known = {**SERVER_ERROR_CODES, **CLIENT_ERROR_CODES, **REGISTRY_ERROR_CODES}
    unknown = [name for name in _RECONSTRUCTORS if name not in known]
    assert not unknown, f"reconstructors keyed on unknown error names: {unknown}"


def test_transport_json_or_raise_uses_reconstruction():
    from tetherto.qvac_sdk.bare_rpc_transport import _json_or_raise

    with pytest.raises(ContextOverflowError):
        _json_or_raise(
            b'{"type":"error","message":"prompt exceeds...","name":"CONTEXT_OVERFLOW",'
            b'"code":52421,"typedFields":{"promptTokens":100,"ctxSize":50}}'
        )
    with pytest.raises(RPCError):
        _json_or_raise(b'{"type":"error","message":"plain failure"}')


def test_session_errors_reconstruct_with_typed_fields():
    from tetherto.qvac_sdk.errors import (
        ModelLeasedError,
        ModelReconfiguredError,
        OwnerOnlyError,
        SessionIdConflictError,
        SessionNotOpenError,
    )

    conflict = reconstruct_error(
        _envelope(name="SESSION_ID_CONFLICT", typedFields={"sessionId": "s-1"})
    )
    assert isinstance(conflict, SessionIdConflictError)
    assert conflict.session_id == "s-1"

    not_open = reconstruct_error(
        _envelope(name="SESSION_NOT_OPEN", typedFields={"sessionId": "s-2"})
    )
    assert isinstance(not_open, SessionNotOpenError)
    assert not_open.session_id == "s-2"

    leased = reconstruct_error(
        _envelope(name="MODEL_LEASED", typedFields={"modelId": "m-1", "leaseCount": 2})
    )
    assert isinstance(leased, ModelLeasedError)
    assert (leased.model_id, leased.lease_count) == ("m-1", 2)

    owner_only = reconstruct_error(
        _envelope(
            name="OWNER_ONLY", typedFields={"operation": "close", "sessionId": "s-3"}
        )
    )
    assert isinstance(owner_only, OwnerOnlyError)
    assert (owner_only.operation, owner_only.session_id) == ("close", "s-3")

    reconfigured = reconstruct_error(
        _envelope(name="MODEL_RECONFIGURED", typedFields={"modelId": "m-2"})
    )
    assert isinstance(reconfigured, ModelReconfiguredError)
    assert reconfigured.model_id == "m-2"


def test_session_grant_errors_round_trip_their_typed_fields():
    from tetherto.qvac_sdk.errors import (
        CapabilityNotGrantedError,
        SessionGrantInvalidError,
    )

    refused = reconstruct_error(
        _envelope(
            name="CAPABILITY_NOT_GRANTED",
            typedFields={
                "operation": "transcribeStream",
                "sessionId": "s-1",
                "required": "transcription/transcribeStream",
            },
        )
    )
    assert isinstance(refused, CapabilityNotGrantedError)
    assert (refused.operation, refused.session_id, refused.required) == (
        "transcribeStream",
        "s-1",
        "transcription/transcribeStream",
    )

    uncovered = reconstruct_error(
        _envelope(
            name="CAPABILITY_NOT_GRANTED",
            typedFields={
                "operation": "debugDump",
                "sessionId": "s-1",
                "required": None,
            },
        )
    )
    assert isinstance(uncovered, CapabilityNotGrantedError)
    assert uncovered.required is None

    invalid = reconstruct_error(
        _envelope(
            name="SESSION_GRANT_INVALID",
            typedFields={
                "sessionId": "s-2",
                "permission": "embedding/embed",
                "details": "no registered plugin declares it",
            },
        )
    )
    assert isinstance(invalid, SessionGrantInvalidError)
    assert (invalid.session_id, invalid.permission, invalid.details) == (
        "s-2",
        "embedding/embed",
        "no registered plugin declares it",
    )


def test_session_endpoint_errors_carry_the_contract_names_codes_and_fields():
    from tetherto.qvac_sdk.errors import (
        EndpointConnectFailedError,
        EndpointConnectionLostError,
        EndpointProtocolIncompatibleError,
        SessionEndpointUnavailableError,
        SessionTokenRejectedError,
    )

    # What a `mintSessionToken` on a runtime that cannot listen answers with.
    unavailable = reconstruct_error(
        _envelope(
            name="SESSION_ENDPOINT_UNAVAILABLE",
            code=53628,
            message="The runtime cannot accept session connections: cannot listen",
            typedFields={"details": "cannot listen"},
        )
    )
    assert isinstance(unavailable, SessionEndpointUnavailableError)
    assert unavailable.details == "cannot listen"
    assert unavailable.code == 53628

    lost = EndpointConnectionLostError("runtime-lost")
    assert (lost.name, lost.code, lost.reason, lost.terminal) == (
        "ENDPOINT_CONNECTION_LOST",
        53630,
        "runtime-lost",
        True,
    )
    incompatible = EndpointProtocolIncompatibleError(2, (1,))
    assert (incompatible.name, incompatible.code) == (
        "ENDPOINT_PROTOCOL_INCOMPATIBLE",
        53629,
    )
    assert (incompatible.offered, incompatible.supported) == ("2", (1,))
    rejected = SessionTokenRejectedError()
    assert (rejected.name, rejected.code) == ("SESSION_TOKEN_REJECTED", 53627)
    failed = EndpointConnectFailedError("no answer")
    assert (failed.name, failed.code, failed.details) == (
        "ENDPOINT_CONNECT_FAILED",
        53631,
        "no answer",
    )
    assert all(
        isinstance(error, QvacError)
        for error in (unavailable, lost, incompatible, rejected, failed)
    )
