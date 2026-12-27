from tetherto.qvac_sdk._generated.models._internal import (
    LoadModelSrcRequestSdcppGenerationModelConfig,
)

UNET = (
    "registry://s3/qvac_models_compiled/ggml/stable-diffusion/2026-11-19/"
    "sd21base_unet_p6.mlmodelc"
)
FLUX_ROOT = "registry://s3/qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/"


def test_core_ml_sidecar_sources_serialize_under_their_wire_names() -> None:
    payload = {
        "prediction": "eps",
        "taesdModelSrc": "/models/taesd.safetensors",
        "coremlUnetModelSrc": UNET,
        "coremlTaeDecoderModelSrc": {"src": "/models/taesd_decoder.mlmodelc"},
    }
    config = LoadModelSrcRequestSdcppGenerationModelConfig.model_validate(payload)

    assert config.coreml_unet_model_src is not None
    assert config.model_dump(mode="json", by_alias=True, exclude_unset=True) == payload


def test_flux2_core_ml_sidecar_sources_serialize_under_their_wire_names() -> None:
    payload = {
        "prediction": "flux2_flow",
        "llmModelSrc": "/models/Qwen3-4B-Q4_K_M.gguf",
        "taesdModelSrc": "/models/taef2.safetensors",
        "coremlDiffusionModelSrc": FLUX_ROOT + "klein4b_512",
        "coremlTextEncoderModelSrc": {"src": FLUX_ROOT + "qwen3_te_512/"},
        "coremlTaeDecoderModelSrc": FLUX_ROOT + "taef2_decoder_512.mlmodelc",
    }
    config = LoadModelSrcRequestSdcppGenerationModelConfig.model_validate(payload)

    assert config.coreml_diffusion_model_src is not None
    assert config.coreml_text_encoder_model_src is not None
    assert config.model_dump(mode="json", by_alias=True, exclude_unset=True) == payload
