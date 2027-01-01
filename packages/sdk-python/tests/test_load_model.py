"""Unit tests for tetherto.qvac_sdk._api.load_model's client-side behavior (type
inference, alias normalization, mismatch validation, requestId threading,
progress streaming) and the tetherto.qvac_sdk.model_types helpers -- all against a fake
transport, mirroring the JS load-model unit coverage."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from tetherto.qvac_sdk import _api as api
from tetherto.qvac_sdk._generated.models._internal import ReloadConfigRequest
from tetherto.qvac_sdk.errors import (
    ModelLoadFailedError,
    ModelSrcTypeMismatchError,
    ModelTypeRequiredError,
    RequestValidationError,
    StreamEndedError,
)
from tetherto.qvac_sdk.model_types import (
    infer_model_type_from_model_src,
    is_builtin_model_type,
    normalize_model_type,
    resolve_canonical_engine,
)
from tetherto.qvac_sdk.models import LAYA_MULTILINGUAL_322M_Q8_0, QWEN3_600M_INST_Q4

OK = {"type": "loadModel", "success": True, "modelId": "m-1"}


@pytest.mark.parametrize(
    "key", ["modelSrc", "model_src", "withProgress", "with_progress", "seed"]
)
@pytest.mark.parametrize("value", [True, None])
def test_reload_config_rejects_forbidden_fields(key: str, value: bool | None) -> None:
    payload = {
        "type": "loadModel",
        "modelId": "0123456789abcdef",
        "modelType": "whisper",
        "modelConfig": {"language": "es"},
    }
    assert ReloadConfigRequest.model_validate(payload)
    with pytest.raises(ValidationError, match=key):
        ReloadConfigRequest.model_validate({**payload, key: value})


class FakeTransport:
    def __init__(self, response=None, stream=None):
        self.response = response
        self.stream = stream or []
        # Any (not dict | None): tests index into it right after the call,
        # so a None here should fail the test, not need a narrowing assert.
        self.sent: Any = None

    async def call(self, payload):
        self.sent = payload
        return self.response

    async def call_stream(self, payload):
        self.sent = payload
        for item in self.stream:
            yield item

    async def call_duplex(self, payload, up):
        raise NotImplementedError
        yield


# ---- model_types helpers -------------------------------------------------


def test_normalize_model_type_resolves_aliases_and_passes_custom_through():
    assert normalize_model_type("llm") == "llamacpp-completion"
    assert normalize_model_type("llamacpp-completion") == "llamacpp-completion"
    assert normalize_model_type("my-custom-plugin") == "my-custom-plugin"


def test_resolve_canonical_engine_handles_legacy_and_onnx_tts():
    assert resolve_canonical_engine("@qvac/llm-llamacpp") == "llamacpp-completion"
    assert resolve_canonical_engine("translation") == "nmtcpp-translation"
    # Registry rows may still say onnx-tts; it routes to the GGML engine.
    assert resolve_canonical_engine("onnx-tts") == "tts-ggml"
    assert resolve_canonical_engine("not-an-engine") is None


def test_is_builtin_model_type():
    assert is_builtin_model_type("llm")
    assert is_builtin_model_type("sdcpp-generation")
    assert not is_builtin_model_type("my-custom-plugin")
    assert not is_builtin_model_type(None)


def test_infer_from_model_constant_and_descriptor_dict():
    # ModelConstant dataclasses carry a canonical engine.
    assert infer_model_type_from_model_src(QWEN3_600M_INST_Q4) == "llamacpp-completion"
    # A descriptor dict falls back from engine to addon.
    assert (
        infer_model_type_from_model_src({"src": "x.gguf", "addon": "embeddings"})
        == "llamacpp-embedding"
    )
    # Plain strings carry nothing to infer from.
    assert infer_model_type_from_model_src("/models/x.gguf") is None


# ---- load_model wrapper --------------------------------------------------


async def test_load_model_infers_type_from_descriptor():
    transport = FakeTransport(response=OK)
    model_id = await api.load_model(transport, model_src=QWEN3_600M_INST_Q4)
    assert model_id == "m-1"
    assert transport.sent["modelType"] == "llamacpp-completion"
    # The wire modelSrc is the descriptor's src string, not the dataclass.
    assert transport.sent["modelSrc"] == QWEN3_600M_INST_Q4.src


async def test_load_model_sends_the_descriptor_checksum():
    transport = FakeTransport(response=OK)
    await api.load_model(transport, model_src=QWEN3_600M_INST_Q4)
    assert transport.sent["sha256Checksum"] == QWEN3_600M_INST_Q4.sha256_checksum

    pinned = "a" * 64
    await api.load_model(
        transport,
        model_src={"src": "https://example.com/m.gguf", "sha256Checksum": pinned},
        model_type="llamacpp-completion",
    )
    assert transport.sent["sha256Checksum"] == pinned

    await api.load_model(
        transport, model_src="/models/x.gguf", model_type="llamacpp-completion"
    )
    assert "sha256Checksum" not in transport.sent


async def test_laya_constant_infers_decision_engine():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport,
        model_src=LAYA_MULTILINGUAL_322M_Q8_0,
        model_config={"device": "cpu"},
    )
    assert LAYA_MULTILINGUAL_322M_Q8_0.addon == "decision"
    assert transport.sent["modelType"] == "llamacpp-decision"


async def test_laya_constant_rejects_embedding_engine_override():
    transport = FakeTransport(response=OK)
    with pytest.raises(ModelSrcTypeMismatchError):
        await api.load_model(
            transport,
            model_src=LAYA_MULTILINGUAL_322M_Q8_0,
            model_type="llamacpp-embedding",
        )
    assert transport.sent is None


async def test_load_model_requires_type_for_plain_string_src():
    transport = FakeTransport(response=OK)
    with pytest.raises(ModelTypeRequiredError):
        await api.load_model(transport, model_src="/models/x.gguf")


async def test_load_model_alias_warns_and_normalizes():
    transport = FakeTransport(response=OK)
    with pytest.warns(
        DeprecationWarning, match='alias.*"llamacpp-completion"'
    ) as record:
        await api.load_model(transport, model_src="/models/x.gguf", model_type="llm")
    assert record[0].filename == __file__
    assert transport.sent["modelType"] == "llamacpp-completion"


async def test_load_model_sends_a_config_key_given_by_its_python_name():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport,
        model_src="/models/x.gguf",
        model_type="llamacpp-completion",
        model_config={"ctx_size": 2048},
    )
    assert transport.sent["modelConfig"]["ctxSize"] == 2048


async def test_load_model_explicit_type_mismatch_raises():
    transport = FakeTransport(response=OK)
    with pytest.raises(ModelSrcTypeMismatchError) as excinfo:
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, model_type="whisper"
        )
    assert excinfo.value.inferred == "llamacpp-completion"
    assert excinfo.value.resolved == "whispercpp-transcription"


async def test_load_model_generates_request_id_when_omitted():
    transport = FakeTransport(response=OK)
    await api.load_model(transport, model_src=QWEN3_600M_INST_Q4)
    assert isinstance(transport.sent["requestId"], str)
    assert len(transport.sent["requestId"]) == 36  # uuid4 wire shape


async def test_load_model_threads_explicit_request_id():
    transport = FakeTransport(response=OK)
    await api.load_model(transport, model_src=QWEN3_600M_INST_Q4, request_id="req-42")
    assert transport.sent["requestId"] == "req-42"


async def test_load_model_sends_the_model_fit_group_in_wire_keys():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport,
        model_src=QWEN3_600M_INST_Q4,
        model_fit={
            "policy": "refuse",
            "strategy": "use-total-memory",
            "reserve_bytes": 2048,
        },
    )
    assert transport.sent["modelFit"] == {
        "policy": "refuse",
        "strategy": "use-total-memory",
        "reserveBytes": 2048,
    }


async def test_load_model_sends_only_the_model_fit_keys_given():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport, model_src=QWEN3_600M_INST_Q4, model_fit={"policy": "off"}
    )
    assert transport.sent["modelFit"] == {"policy": "off"}


async def test_load_model_sends_the_deprecated_model_fit_policy_as_the_policy():
    transport = FakeTransport(response=OK)
    with pytest.warns(DeprecationWarning, match="model_fit_policy") as record:
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, model_fit_policy="refuse"
        )
    assert record[0].filename == __file__
    assert transport.sent["modelFit"] == {"policy": "refuse"}
    assert "modelFitPolicy" not in transport.sent


async def test_load_model_model_fit_policy_wins_over_the_deprecated_one():
    transport = FakeTransport(response=OK)
    with pytest.warns(DeprecationWarning):
        await api.load_model(
            transport,
            model_src=QWEN3_600M_INST_Q4,
            model_fit={"policy": "off", "reserve_bytes": 2048},
            model_fit_policy="refuse",
        )
    assert transport.sent["modelFit"] == {"policy": "off", "reserveBytes": 2048}


async def test_load_model_omits_model_fit_when_unset():
    transport = FakeTransport(response=OK)
    await api.load_model(transport, model_src=QWEN3_600M_INST_Q4)
    assert "modelFit" not in transport.sent


@pytest.mark.parametrize(
    "model_fit",
    [{"policy": "strict"}, {"reserve_bytes": -1}, {"reserve_bytes": 1.5}],
)
async def test_load_model_rejects_a_model_fit_value_out_of_range(model_fit: Any):
    transport = FakeTransport(response=OK)
    with pytest.raises(RequestValidationError, match="modelFit"):
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, model_fit=model_fit
        )
    assert transport.sent is None


async def test_load_model_rejects_an_unknown_model_fit_key():
    transport = FakeTransport(response=OK)
    model_fit: Any = {"reserveBytes": 2048}
    with pytest.raises(RequestValidationError, match="'reserveBytes'"):
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, model_fit=model_fit
        )
    assert transport.sent is None


async def test_load_model_failure_raises_typed_error():
    transport = FakeTransport(
        response={"type": "loadModel", "success": False, "error": "no disk"}
    )
    with pytest.raises(ModelLoadFailedError, match="no disk"):
        await api.load_model(transport, model_src=QWEN3_600M_INST_Q4)


async def test_load_model_reload_config_path_skips_type_handling():
    transport = FakeTransport(response=OK)
    model_id = await api.load_model(
        transport,
        model_id="0123456789abcdef",
        model_type="whisper",
        model_config={"language": "es"},
    )
    assert model_id == "m-1"
    assert transport.sent["modelId"] == "0123456789abcdef"
    assert "modelSrc" not in transport.sent
    # Reload keeps the given type verbatim (the wire accepts the alias).
    assert transport.sent["modelType"] == "whisper"


async def test_load_model_reload_sends_the_request_id_cancel_can_target():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport,
        model_id="0123456789abcdef",
        model_type="whisper",
        model_config={"language": "es"},
        request_id="reload-1",
    )
    assert transport.sent["requestId"] == "reload-1"


async def test_load_model_with_progress_forwards_events_and_returns_id():
    progress = {
        "type": "modelProgress",
        "downloadKey": "x.gguf",
        "downloaded": 1,
        "total": 2,
        "percentage": 50,
    }
    transport = FakeTransport(stream=[progress, OK])
    seen: list[Any] = []
    model_id = await api.load_model(
        transport, model_src=QWEN3_600M_INST_Q4, on_progress=seen.append
    )
    assert model_id == "m-1"
    assert [event.percentage for event in seen] == [50]
    assert transport.sent["withProgress"] is True


async def test_load_model_with_progress_failure_raises():
    transport = FakeTransport(
        stream=[{"type": "loadModel", "success": False, "error": "download failed"}]
    )
    with pytest.raises(ModelLoadFailedError, match="download failed"):
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, on_progress=lambda e: None
        )


async def test_load_model_with_progress_stream_ending_early_raises():
    transport = FakeTransport(stream=[])
    with pytest.raises(StreamEndedError):
        await api.load_model(
            transport, model_src=QWEN3_600M_INST_Q4, on_progress=lambda e: None
        )


async def test_load_model_sends_empty_model_src_for_a_bundled_addon():
    transport = FakeTransport(response=OK)
    model_id = await api.load_model(transport, model_type="ggml-classification")
    assert model_id == "m-1"
    # Every arm of the wire union requires the field; omitting it matches none.
    assert transport.sent["modelSrc"] == ""


async def test_load_model_accepts_a_config_key_spelled_by_its_python_name():
    transport = FakeTransport(response=OK)
    await api.load_model(
        transport,
        model_src="/m/ocr-latin.gguf",
        model_type="ggml-ocr",
        model_config={"detector_model_src": "/m/craft.gguf"},
    )
    assert transport.sent is not None


async def test_load_model_rejects_a_model_config_key_the_type_does_not_define():
    transport = FakeTransport(response=OK)
    with pytest.raises(RequestValidationError):
        await api.load_model(
            transport,
            model_src=QWEN3_600M_INST_Q4,
            model_config={"no_mmap": True},
        )
    assert transport.sent is None
