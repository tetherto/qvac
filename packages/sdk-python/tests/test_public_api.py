"""Parity guard for the flat public API (Phase E of the drift plan).

Fails if the flat `tetherto.qvac_sdk` surface stops covering a generated contract method,
if an ergonomic wrapper stops shadowing its generated namesake, or if a
capability the JS `@qvac/sdk` client/api exports loses its Python equivalent.
"""

from __future__ import annotations

import tetherto.qvac_sdk as qvac
import tetherto.qvac_sdk.methods as _methods


def test_every_generated_method_is_reachable_from_flat_qvac():
    # completion_orchestrate is deliberately kept off the flat surface (worker
    # plumbing with no JS client wrapper -- see tetherto/qvac_sdk/__init__.py); it stays
    # reachable as tetherto.qvac_sdk._completion.completion_orchestrate.
    missing = [
        name
        for name in _methods.__all__
        if name != "completion_orchestrate" and not hasattr(qvac, name)
    ]
    assert not missing, f"generated methods missing from flat qvac: {missing}"


def test_completion_orchestrate_is_not_on_the_flat_surface():
    assert not hasattr(qvac, "completion_orchestrate")
    assert "completion_orchestrate" not in qvac.__all__
    from tetherto.qvac_sdk._completion import completion_orchestrate

    assert completion_orchestrate.__module__ == "tetherto.qvac_sdk._completion"


def test_js_logger_and_profiler_facades_are_intentionally_absent():
    # The JS/TS top-level `getLogger` and process-wide `profiler` facades are
    # deliberately not ported: Python uses stdlib `logging` and the per-call
    # `profiled_call` instead (see logging_streams.py / profiling.py docstrings
    # and the docs-site Logging/Profiler pages). Guard the decision so it is not
    # "fixed" as drift. The log-stream surface and per-call profiling DO exist.
    assert not hasattr(qvac, "get_logger")
    assert not hasattr(qvac, "getLogger")
    assert not hasattr(qvac, "profiler")
    assert hasattr(qvac, "logging_stream")
    assert hasattr(qvac, "subscribe_server_logs")
    from tetherto.qvac_sdk.profiling import profiled_call

    assert profiled_call.__module__ == "tetherto.qvac_sdk.profiling"


def test_ergonomic_wrappers_shadow_generated_stubs():
    # These names exist as both a generated stub and a hand-written wrapper;
    # the flat surface must resolve to the wrapper, not the raw stub.
    assert qvac.load_model.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.assess_model_fit.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.unload_model.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.cancel.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.delete_cache.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.translate.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.model_registry_list.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.model_registry_search.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.model_registry_get_model.__module__ == "tetherto.qvac_sdk._api"
    assert qvac.mint_session_token.__module__ == "tetherto.qvac_sdk._api"
    # completion is a wrapper with no generated namesake (completionStream is).
    assert qvac.completion.__module__ == "tetherto.qvac_sdk._completion"


def test_js_client_api_capabilities_have_python_equivalents():
    # The runtime exports of @qvac/sdk's client/api (index.ts), mapped to their
    # Python names.
    js_to_python = {
        "audioGen": "audio_gen_stream",
        "audioEdit": "audio_edit_stream",
        "audioUnderstand": "audio_understand",
        "batchCompletion": "batch_completion_stream",
        "completion": "completion",
        "deleteCache": "delete_cache",
        "loadModel": "load_model",
        "assessModelFit": "assess_model_fit",
        "downloadAsset": "download_asset",
        "heartbeat": "heartbeat",
        "unloadModel": "unload_model",
        "transcribe": "transcribe",
        "transcribeStream": "transcribe_stream",
        "bciTranscribe": "bci_transcribe",
        "bciTranscribeStream": "bci_transcribe_stream",
        "embed": "embed",
        "finetune": "finetune",
        "translate": "translate",
        "cancel": "cancel",
        "textToSpeech": "text_to_speech",
        "textToSpeechStream": "text_to_speech_stream",
        "getModelInfo": "get_model_info",
        "getLoadedModelInfo": "get_loaded_model_info",
        "loggingStream": "logging_stream",
        "subscribeServerLogs": "subscribe_server_logs",
        "ocr": "ocr_stream",
        "invokePlugin": "invoke_plugin",
        "invokePluginStream": "invoke_plugin_stream",
        "diffusion": "diffusion_stream",
        "classify": "classify",
        "video": "video_stream",
        "upscale": "upscale_stream",
        "modelRegistryList": "model_registry_list",
        "modelRegistrySearch": "model_registry_search",
        "modelRegistryGetModel": "model_registry_get_model",
        "suspend": "suspend",
        "resume": "resume",
        "state": "state",
        "vla": "vla",
        "vlaHparams": "vla_hparams",
        "vlaPreprocessImage": "vla_preprocess_image",
        "vlaPadState": "vla_pad_state",
        # createVectorIndex/loadVectorIndex return a handle object in JS; Python
        # reaches the same worker operations through the generated stub.
        "createVectorIndex": "vector_index",
        "loadVectorIndex": "vector_index",
        # These two are exported from the JS package root, beside `openSession`.
        "mintSessionToken": "mint_session_token",
        "connectSession": "connect_session",
    }
    missing = {js: py for js, py in js_to_python.items() if not hasattr(qvac, py)}
    assert not missing, f"JS client/api capabilities missing from qvac: {missing}"
    assert "connect_session" in qvac.__all__
    assert qvac.connect_session.__module__ == "tetherto.qvac_sdk.session_endpoint"


def test_asr_backend_ids_decode_backend_id_without_hardcoding():
    # stats.backend_id is a bare number on the wire; this is the vocabulary that
    # decodes it, mirroring the TS SDK's ASR_BACKEND_IDS.
    import json
    from pathlib import Path

    from tetherto.qvac_sdk import ASR_BACKEND_IDS

    assert "ASR_BACKEND_IDS" in qvac.__all__
    assert ASR_BACKEND_IDS["CUDA"] == 2
    assert ASR_BACKEND_IDS["CPU"] == 0

    contract = (
        Path(__file__).resolve().parents[2]
        / "sdk"
        / "contract"
        / "numeric-constants.json"
    )
    assert ASR_BACKEND_IDS == json.loads(contract.read_text())["ASR_BACKEND_IDS"]
