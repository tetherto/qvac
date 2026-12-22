"""Hand-written ergonomic wrappers mirroring the JS SDK's `client/api/*.ts`
layer: each function reshapes caller-friendly parameters into the wire
request, validates the response, and raises on failure — the same job the
JS convenience functions do on top of the raw generated stubs
(`tetherto.qvac_sdk.methods`).

Asyncio-native, matching the JS SDK and tetherto.qvac_sdk._transport.Transport.

The wrappers with larger client-side machinery live in their own modules:
completion's tool/MCP orchestration in `_completion`, vla's tensor marshaling
in `vla`, and the duplex streaming sessions in `sessions`.
"""

from __future__ import annotations

import asyncio
import uuid
import warnings
from collections.abc import AsyncIterator, Callable
from typing import Annotated, Any, Literal, TypedDict, get_args, get_origin

from pydantic import BaseModel, RootModel, ValidationError

from ._generated import methods as _methods
from ._generated.models import (
    AssessModelFitRequestModelsItemModelSrc,
    LoadModelCustomPluginRequest,
    LoadModelSrcRequest,
    ModelRegistryGetModelResponseModel,
    ModelRegistryListResponseModelsItem,
    ModelRegistrySearchResponseModelsItem,
)
from ._transport import Transport

# Re-exported so `tetherto.qvac_sdk.api.CancelFailedError` etc. keep resolving; the classes
# now live in tetherto.qvac_sdk.errors as part of the one QvacError hierarchy.
from .errors import (  # noqa: F401
    CancelFailedError,
    DeleteCacheFailedError,
    InvalidCancelParamsError,
    InvalidDeleteCacheParamsError,
    ModelLoadFailedError,
    ModelRegistryQueryFailedError,
    ModelTypeRequiredError,
    ModelUnloadFailedError,
    RequestValidationError,
    StreamEndedError,
)
from .logging_streams import (
    start_logging_stream_for_model,
    stop_logging_stream_for_model,
)
from .model_types import (
    assert_model_src_matches_model_type,
    infer_model_type_from_model_src,
    is_builtin_model_type,
    is_model_type_alias,
    model_src_checksum,
    model_src_to_fit_wire,
    model_src_to_wire,
    normalize_model_type,
    to_wire_base64,
)
from .schemas import (
    AssessModelFitRequest,
    AssessModelFitResponse,
    CancelRequest,
    CancelResponse,
    ClassifyRequest,
    DeleteCacheRequest,
    DeleteCacheResponse,
    LoadModelRequest,
    ModelProgressResponse,
    ModelRegistryGetModelRequest,
    ModelRegistryGetModelResponse,
    ModelRegistryListRequest,
    ModelRegistryListResponse,
    ModelRegistrySearchRequest,
    ModelRegistrySearchResponse,
    PluginInvokeRequest,
    PluginInvokeResponse,
    PluginInvokeStreamRequest,
    PluginInvokeStreamResponse,
    TranslateRequest,
    TranslateResponse,
    UnloadModelRequest,
    UnloadModelResponse,
)

# Contract enum values; tests/test_api_literals.py holds them to the generated models.
ModelFitPolicy = Literal["log", "refuse", "off"]
ModelFitStrategy = Literal["use-free-memory", "use-total-memory"]


class LoadModelFit(TypedDict, total=False):
    """The fit check before one load. Each key set replaces the config's
    `modelFit` value for this call."""

    policy: ModelFitPolicy
    strategy: ModelFitStrategy
    reserve_bytes: int


_MODEL_FIT_KEYS = {
    "policy": "policy",
    "strategy": "strategy",
    "reserve_bytes": "reserveBytes",
}


def _model_fit_to_wire(model_fit: LoadModelFit) -> dict[str, Any]:
    unknown = sorted(set(model_fit) - set(_MODEL_FIT_KEYS))
    if unknown:
        named = ", ".join(repr(key) for key in unknown)
        raise RequestValidationError(f"loadModel model_fit has no {named}")
    return {_MODEL_FIT_KEYS[key]: value for key, value in model_fit.items()}


def _fit_with_deprecated_policy(
    model_fit: LoadModelFit | None, model_fit_policy: ModelFitPolicy | None
) -> LoadModelFit | None:
    if model_fit_policy is None:
        return model_fit
    warnings.warn(
        '`model_fit_policy` is deprecated. Use `model_fit={"policy": ...}`.',
        DeprecationWarning,
        stacklevel=3,
    )
    return {"policy": model_fit_policy, **(model_fit or {})}


def _dump(model: Any) -> dict[str, Any]:
    return model.model_dump(mode="json", by_alias=True, exclude_unset=True)


def generate_client_request_id() -> str:
    """UUIDv4 for client-side request ids -- the same value goes on the wire
    (`requestId`) and is what `cancel(request_id=...)` targets, mirroring the
    JS SDK's generateClientRequestId contract."""
    return str(uuid.uuid4())


def _start_model_logging(transport: Transport, model_id: str, logger: Any) -> None:
    """Best-effort: a broken logging stream must not fail the load (JS
    catches and warns the same way)."""
    try:
        start_logging_stream_for_model(transport, model_id, logger)
    except Exception:
        warnings.warn(
            f"Failed to start logging stream for model {model_id}",
            RuntimeWarning,
            stacklevel=3,
        )


def _config_srcs_to_wire(value: Any) -> Any:
    """Reduce every model descriptor inside a config to its `src` string."""
    if isinstance(value, list):
        return [_config_srcs_to_wire(item) for item in value]
    if isinstance(value, dict):
        return {key: _config_srcs_to_wire(item) for key, item in value.items()}
    return model_src_to_wire(value)


def _fit_config_to_wire(value: Any) -> Any:
    """Turn every model descriptor inside a config into the full camelCase
    descriptor the assessModelFit wire takes."""
    if isinstance(value, list):
        return [_fit_config_to_wire(item) for item in value]
    descriptor = model_src_to_fit_wire(value)
    if isinstance(descriptor, dict) and isinstance(descriptor.get("src"), str):
        return AssessModelFitRequestModelsItemModelSrc.model_validate(
            descriptor
        ).model_dump(mode="json", by_alias=True, exclude_none=True)
    if isinstance(value, dict):
        return {key: _fit_config_to_wire(item) for key, item in value.items()}
    return value


def _canonical_model_type(model_type: str, stacklevel: int) -> str:
    """The canonical form of `model_type`, warning when it is an alias.
    `stacklevel` counts from the caller of this function."""
    if is_model_type_alias(model_type):
        canonical = normalize_model_type(model_type)
        warnings.warn(
            f'Model type "{model_type}" is an alias and will be '
            f'deprecated. Use "{canonical}" instead.',
            DeprecationWarning,
            stacklevel=stacklevel + 1,
        )
    return normalize_model_type(model_type)


def _first_validation_problem(error: ValidationError, method: str) -> str:
    """One line describing why a request was refused."""
    problems = error.errors()
    if not problems:
        return f"{method} request failed validation"
    problem = problems[0]
    where = ".".join(str(part) for part in problem.get("loc", ()))
    return f"{method} request failed validation: {where}: {problem.get('msg')}"


def _unwrap_root(value: Any) -> Any:
    while isinstance(value, RootModel):
        value = value.root
    return value


def _reject_builtin_type_as_custom_plugin(
    payload: dict[str, Any], request: Any
) -> None:
    """Refuse a built-in `modelType` whose `modelConfig` matched only the
    custom-plugin branch. The engine keeps built-in types out of that branch,
    so the type's own branch refused the config: raise with its problem."""
    model_type = payload.get("modelType")
    if (
        "modelConfig" not in payload
        or not isinstance(_unwrap_root(request), LoadModelCustomPluginRequest)
        or not is_builtin_model_type(model_type)
    ):
        return
    annotation = LoadModelSrcRequest.model_fields["root"].annotation
    if get_origin(annotation) is Annotated:
        annotation = get_args(annotation)[0]
    for branch in get_args(annotation):
        if branch is LoadModelCustomPluginRequest:
            continue
        try:
            branch.model_validate(payload)
        except ValidationError as error:
            if any(problem["loc"][:1] == ("modelType",) for problem in error.errors()):
                continue
            raise RequestValidationError(
                _first_validation_problem(error, "loadModel")
            ) from error
    raise RequestValidationError(
        f"loadModel request failed validation: modelType {model_type!r}"
    )


def _reject_unknown_config_keys(payload: dict[str, Any], request: Any) -> None:
    """Refuse a `modelConfig` key the model type does not define, by alias or
    by Python name, since the generated models accept both."""
    sent = payload.get("modelConfig")
    if not isinstance(sent, dict) or not sent:
        return
    matched = _unwrap_root(request)
    config = next(
        (
            _unwrap_root(getattr(matched, name))
            for name, field in type(matched).model_fields.items()
            if field.alias == "modelConfig"
        ),
        None,
    )
    if (
        not isinstance(config, BaseModel)
        or type(config).model_config.get("extra") == "allow"
    ):
        return
    legal = {
        key
        for name, field in type(config).model_fields.items()
        for key in (name, field.alias)
        if key is not None
    }
    unknown = sorted(set(sent) - legal)
    if unknown:
        named = ", ".join(repr(key) for key in unknown)
        raise RequestValidationError(
            f"modelConfig has no {named} for modelType {payload.get('modelType')!r}"
        )


async def load_model(
    transport: Transport,
    *,
    model_src: Any = None,
    model_type: str | None = None,
    model_config: dict[str, Any] | None = None,
    model_name: str | None = None,
    model_id: str | None = None,
    on_progress: Callable[[ModelProgressResponse], None] | None = None,
    request_id: str | None = None,
    seed: bool | None = None,
    model_fit: LoadModelFit | None = None,
    model_fit_policy: ModelFitPolicy | None = None,
    logger: Any = None,
) -> str:
    """Ergonomic loadModel mirroring JS's `client/api/load-model.ts`:

    - `model_src` accepts a plain string, a `tetherto.qvac_sdk.models` ModelConstant, or a
      descriptor dict; the wire gets the descriptor's `src` string, and its
      `sha256Checksum`, which the worker checks the resolved file against.
    - `model_type` may be omitted when it's inferable from the descriptor's
      engine/addon (raises ModelTypeRequiredError otherwise), accepts
      deprecated aliases ("llm", "whisper", ...) with a DeprecationWarning,
      and is normalized to the canonical form the wire contract requires.
    - An explicit `model_type` that contradicts the descriptor raises
      ModelSrcTypeMismatchError.
    - `model_id` (without `model_src`) is the hot-reload-config path; type
      handling is skipped, matching JS.
    - `request_id` is client-generated when omitted and threaded onto the
      wire so `cancel(request_id=...)` can target this load; pass your own
      to hold the id before awaiting.
    - `model_fit` sets the fit check for this load: `policy` ("log" loads a
      model that does not fit and logs it, "refuse" stops it, "off" skips the
      check), `strategy` ("use-free-memory" or "use-total-memory") and
      `reserve_bytes`, the memory to keep free on every device, which llama.cpp
      loads also keep free when they place the model.
      Each key set replaces the config's `modelFit` value; a key left out keeps
      it. Any other key raises RequestValidationError.
    - `model_fit_policy` is deprecated, with a DeprecationWarning: it sets
      `model_fit["policy"]` unless `model_fit` sets it.
    - `on_progress` switches to the streaming call shape and receives each
      ModelProgressResponse.
    - `logger` (anything stdlib-logging-shaped) starts a background logging
      stream forwarding the model's worker logs, mirroring JS's
      startLoggingStreamForModel side effect; `unload_model` stops it.
    """
    is_reload_config = model_id is not None and model_src is None

    resolved_type = model_type
    if not is_reload_config:
        if resolved_type is not None and model_src is not None:
            assert_model_src_matches_model_type(model_src, resolved_type)
        elif resolved_type is None:
            resolved_type = infer_model_type_from_model_src(model_src)
            if not resolved_type:
                raise ModelTypeRequiredError()

        resolved_type = _canonical_model_type(resolved_type, stacklevel=2)

    payload: dict[str, Any] = {"type": "loadModel"}
    if is_reload_config:
        payload["modelId"] = model_id
        if model_type is not None:
            payload["modelType"] = model_type
        # The worker registers a reload under this id, so
        # `cancel(request_id=...)` reaches it while it waits for another load.
        payload["requestId"] = (
            request_id if request_id is not None else generate_client_request_id()
        )
    else:
        # An addon that ships its own weights is loaded by type alone -- `ggml-
        # classification`, `audiogen-ggml`.
        payload["modelSrc"] = (
            model_src_to_wire(model_src) if model_src is not None else ""
        )
        checksum = model_src_checksum(model_src)
        if checksum is not None:
            payload["sha256Checksum"] = checksum
        payload["modelType"] = resolved_type
        payload["requestId"] = (
            request_id if request_id is not None else generate_client_request_id()
        )
        if model_name is not None:
            payload["modelName"] = model_name
        if seed is not None:
            payload["seed"] = seed
        fit = _fit_with_deprecated_policy(model_fit, model_fit_policy)
        if fit is not None:
            payload["modelFit"] = _model_fit_to_wire(fit)
    if model_config is not None:
        payload["modelConfig"] = _config_srcs_to_wire(model_config)

    try:
        request = LoadModelRequest.model_validate(payload)
    except ValidationError as error:
        # JS validates load parameters against its own schema and refuses with
        # REQUEST_VALIDATION_FAILED, so the caller gets an SDK error carrying a code.
        raise RequestValidationError(
            _first_validation_problem(error, "loadModel")
        ) from error
    _reject_builtin_type_as_custom_plugin(payload, request)
    _reject_unknown_config_keys(payload, request)

    if on_progress is not None:
        async for event in _methods.load_model_with_progress(transport, request):
            if isinstance(event, ModelProgressResponse):
                on_progress(event)
                continue
            if not event.success:
                raise ModelLoadFailedError(event.error)
            assert event.model_id is not None
            if logger is not None:
                _start_model_logging(transport, event.model_id, logger)
            return event.model_id
        raise StreamEndedError()

    response = await _methods.load_model(transport, request)
    if not response.success:
        raise ModelLoadFailedError(response.error)
    assert response.model_id is not None
    if logger is not None:
        _start_model_logging(transport, response.model_id, logger)
    return response.model_id


_FIT_CANDIDATE_KEYS = {
    "model_src": "modelSrc",
    "model_type": "modelType",
    "model_config": "modelConfig",
    "transcription_workload": "transcriptionWorkload",
    "tts_workload": "ttsWorkload",
}


def _fit_candidate_to_wire(candidate: dict[str, Any]) -> dict[str, Any]:
    unknown = sorted(set(candidate) - set(_FIT_CANDIDATE_KEYS))
    if unknown:
        named = ", ".join(repr(key) for key in unknown)
        raise RequestValidationError(f"assessModelFit candidate has no {named}")

    model_src = candidate.get("model_src")
    model_type = candidate.get("model_type")
    if model_type is None:
        model_type = infer_model_type_from_model_src(model_src)
        if not model_type:
            raise ModelTypeRequiredError()

    wire: dict[str, Any] = {
        "modelType": _canonical_model_type(model_type, stacklevel=3)
    }
    if model_src is not None:
        wire["modelSrc"] = model_src_to_fit_wire(model_src)
    if candidate.get("model_config") is not None:
        wire["modelConfig"] = _fit_config_to_wire(candidate["model_config"])
    for key in ("transcription_workload", "tts_workload"):
        if candidate.get(key) is not None:
            wire[_FIT_CANDIDATE_KEYS[key]] = candidate[key]
    return wire


async def assess_model_fit(
    transport: Transport,
    *,
    models: list[dict[str, Any]],
    strategy: ModelFitStrategy | None = None,
    reserve_bytes: int | None = None,
) -> AssessModelFitResponse:
    """Ergonomic assessModelFit mirroring JS's `client/api/assess-model-fit.ts`:
    whether the given models fit in this device's memory when loaded together,
    without downloading them.

    - `models` holds one dict per candidate, keyed like `load_model`'s own
      arguments: `model_src`, `model_type`, `model_config`, plus the fit-only
      `transcription_workload` and `tts_workload`. Any other key raises
      RequestValidationError.
    - `model_src` accepts a plain string, a ModelConstant, or a descriptor
      dict. `model_type` may be omitted when the descriptor names its engine
      (raises ModelTypeRequiredError otherwise).

    - `strategy` measures against the memory free right now
      ("use-free-memory") or all the memory the device has
      ("use-total-memory"). `reserve_bytes` is the memory to keep free out of
      that in every memory pool, in bytes. Each one left out comes from the
      config's `modelFit` group. With neither set, the strategy is
      "use-free-memory" and each pool keeps the smaller of 1 GiB and 10% of
      its memory.

    Each model's engine fitter runs against the registry's weightless
    description of the model, or the model itself when it is on disk. The
    memory each load takes is summed per memory pool and compared against the
    memory available there. The engines' own answers play no part. The result
    carries the verdict for the set ("fits", "does-not-fit" or "unknown"), the
    settings it was judged with, each pool with the memory kept free and
    available in it,
    and each model's own verdict, the engine's own answer and stats. The
    answer is advisory: a model that does not fit may still load and run.

    `unknown` is the answer for a load that would start but cannot be sized:
    an engine with no fitter, a load the fitter cannot project, a model with
    no registry description that is not on disk, or a device that reported no
    memory figure to judge against. A load that load_model would refuse raises
    the same error: no plugin for the model type, a config the plugin refuses,
    or a model the fitter cannot read.
    """
    try:
        # A loop, so the alias warning's stacklevel sees no comprehension frame.
        candidates = []
        for candidate in models:
            candidates.append(_fit_candidate_to_wire(candidate))
        payload: dict[str, Any] = {"type": "assessModelFit", "models": candidates}
        if strategy is not None:
            payload["strategy"] = strategy
        if reserve_bytes is not None:
            payload["reserveBytes"] = reserve_bytes
        request = AssessModelFitRequest.model_validate(payload)
    except ValidationError as error:
        raise RequestValidationError(
            _first_validation_problem(error, "assessModelFit")
        ) from error

    return await _methods.assess_model_fit(transport, request)


class TranslateRun:
    """Handles for one translate() call, mirroring the JS return shape:
    `token_stream` (live tokens; empty in non-stream mode), `text` (awaitable
    full text; resolves to "" in stream mode), `translations` (one entry per
    input when `text` was a list, one entry otherwise), and `stats` (awaitable,
    resolved when the terminal done chunk arrives -- in stream mode that
    means once `token_stream` has been consumed to the end). `request_id` is the
    client-generated id threaded on the wire, exposed for `cancel(request_id=...)`,
    mirroring JS."""

    def __init__(
        self,
        token_stream: AsyncIterator[str],
        text: asyncio.Future[str],
        stats: asyncio.Future[Any],
        request_id: str,
        translations: asyncio.Future[list[str]] | None = None,
    ) -> None:
        self.token_stream = token_stream
        self.text = text
        self.stats = stats
        self.request_id = request_id
        if translations is None:
            loop = asyncio.get_running_loop()
            translations = loop.create_future()
            translations.set_result([])
        self.translations = translations


def translate(
    transport: Transport,
    *,
    model_id: str,
    text: str | list[str],
    model_type: str,
    to: str | None = None,
    from_: str | None = None,
    stream: bool = True,
    context: str | None = None,
    request_id: str | None = None,
) -> TranslateRun:
    """Mirrors JS's `client/api/translate.ts`. For LLM-backed translation
    with `from_` omitted, the worker auto-detects the source language and
    raises TranslationFailedError (reconstructed across the RPC boundary) when
    it can't -- detection lives in the worker so every language binding shares
    one detector. NMT models are per-language-pair, so `from_`/`to` don't
    apply to them.

    Must be called with a running event loop (it's a sync constructor for
    async handles, like the JS function)."""
    payload: dict[str, Any] = {
        "type": "translate",
        "modelId": model_id,
        "text": text,
        "stream": stream,
        "modelType": model_type,
    }
    # `from` passes through when provided; when omitted the worker
    # auto-detects the source language (server/bare/ops/translate.ts), so no
    # client-side detector ships here -- one detector, no cross-language drift.
    if from_ is not None:
        payload["from"] = from_
    if to is not None:
        payload["to"] = to
    if context is not None:
        payload["context"] = context
    # Generate a client request id when the caller omits one, thread it on the
    # wire, and expose it on the handle for `cancel(request_id=...)`, mirroring JS.
    resolved_request_id = (
        request_id if request_id is not None else generate_client_request_id()
    )
    payload["requestId"] = resolved_request_id

    request = TranslateRequest.model_validate(payload)
    wire = _dump(request)

    loop = asyncio.get_running_loop()
    stats_future: asyncio.Future[Any] = loop.create_future()

    def _finish_stats(response: TranslateResponse) -> None:
        if not stats_future.done():
            stats_future.set_result(response.stats)

    if stream:

        async def token_stream() -> AsyncIterator[str]:
            async for chunk in transport.call_stream(wire):
                if chunk.get("type") != "translate":
                    continue
                response = TranslateResponse.model_validate(chunk)
                if not response.done:
                    yield response.token
                else:
                    _finish_stats(response)

        text_future: asyncio.Future[str] = loop.create_future()
        text_future.set_result("")
        return TranslateRun(
            token_stream(), text_future, stats_future, resolved_request_id
        )

    async def empty_stream() -> AsyncIterator[str]:
        return
        yield  # pragma: no cover -- makes this an (empty) async generator

    # A batch sends a list and gets one token per input back; a single input gets its
    # text in pieces.
    batched = isinstance(text, list)

    async def collect_translations() -> list[str]:
        collected: list[str] = [] if batched else [""]
        async for chunk in transport.call_stream(wire):
            if chunk.get("type") != "translate":
                continue
            response = TranslateResponse.model_validate(chunk)
            if response.done:
                _finish_stats(response)
            elif batched:
                collected.append(response.token)
            else:
                collected[0] += response.token
        return collected

    # Eager task, matching the JS promise: the wire call starts now, not
    # when `text` is first awaited.
    translations_task = loop.create_task(collect_translations())

    async def joined() -> str:
        return "\n".join(await translations_task)

    return TranslateRun(
        empty_stream(),
        loop.create_task(joined()),
        stats_future,
        resolved_request_id,
        translations_task,
    )


async def classify(
    transport: Transport,
    *,
    model_id: str,
    image: Any,
    top_k: int | None = None,
    width: int | None = None,
    height: int | None = None,
    channels: int | None = None,
    request_id: str | None = None,
) -> list[Any]:
    """Classify an image. Mirrors JS's `classify()`."""
    payload: dict[str, Any] = {
        "type": "classify",
        "modelId": model_id,
        "image": to_wire_base64(image),
    }
    if top_k is not None:
        payload["topK"] = top_k
    if width is not None:
        payload["width"] = width
    if height is not None:
        payload["height"] = height
    if channels is not None:
        payload["channels"] = channels
    if request_id is not None:
        payload["requestId"] = request_id

    request = ClassifyRequest.model_validate(payload)
    async for response in _methods.classify(transport, request):
        if response.done:
            return [_dump(item) for item in response.results]
    return []


async def cancel(
    transport: Transport,
    *,
    request_id: str | None = None,
    model_id: str | None = None,
    kind: str | None = None,
    clear_cache: bool | None = None,
) -> None:
    """Mirrors JS's `cancel()` legacy-shape normalization: a bare
    `request_id` targets one in-flight call (`operation: "request"`); a bare
    `model_id` (with optional `kind`) cancels every in-flight call of that
    kind on that model (`operation: "broad"`)."""
    if request_id is not None:
        wire: dict[str, Any] = {"operation": "request", "requestId": request_id}
        if clear_cache is not None:
            wire["clearCache"] = clear_cache
    elif model_id is not None:
        wire = {"operation": "broad", "modelId": model_id}
        if kind is not None:
            wire["kind"] = kind
    else:
        raise InvalidCancelParamsError()

    request = CancelRequest.model_validate({"type": "cancel", **wire})
    response = CancelResponse.model_validate(await transport.call(_dump(request)))
    if not response.success:
        raise CancelFailedError(response.error)


async def unload_model(
    transport: Transport, model_id: str, clear_storage: bool = False
) -> None:
    """Core wire semantics plus the logging-stream cleanup JS's
    `unloadModel` performs (stopLoggingStreamForModel); connection auto-close
    stays out of scope for the thin per-call transport."""
    request = UnloadModelRequest.model_validate(
        {"type": "unloadModel", "modelId": model_id, "clearStorage": clear_storage}
    )
    response = UnloadModelResponse.model_validate(await transport.call(_dump(request)))
    if not response.success:
        raise ModelUnloadFailedError(model_id)
    if response.released is not False:
        stop_logging_stream_for_model(model_id, transport)


async def invoke_plugin(
    transport: Transport,
    model_id: str,
    handler: str,
    params: Any = None,
    *,
    request_id: str | None = None,
) -> Any:
    """`request_id` is minted when omitted; pass your own to target the invoke
    with `cancel(request_id=...)`."""
    request = PluginInvokeRequest.model_validate(
        {
            "type": "pluginInvoke",
            "modelId": model_id,
            "handler": handler,
            "params": params,
            "requestId": request_id or generate_client_request_id(),
        }
    )
    response = PluginInvokeResponse.model_validate(await transport.call(_dump(request)))
    return response.result


async def invoke_plugin_stream(
    transport: Transport,
    model_id: str,
    handler: str,
    params: Any = None,
    *,
    request_id: str | None = None,
) -> AsyncIterator[Any]:
    request = PluginInvokeStreamRequest.model_validate(
        {
            "type": "pluginInvokeStream",
            "modelId": model_id,
            "handler": handler,
            "params": params,
            "requestId": request_id or generate_client_request_id(),
        }
    )
    async for chunk in transport.call_stream(_dump(request)):
        response = PluginInvokeStreamResponse.model_validate(chunk)
        if not response.done:
            yield response.result


def _validate_registry_response(
    response: Any, fallback_error: str | None = None
) -> None:
    if not response.success:
        raise ModelRegistryQueryFailedError(
            response.error or fallback_error or "Unknown registry error"
        )


async def model_registry_list(
    transport: Transport,
) -> list[ModelRegistryListResponseModelsItem]:
    request = ModelRegistryListRequest.model_validate({"type": "modelRegistryList"})
    response = ModelRegistryListResponse.model_validate(
        await transport.call(_dump(request))
    )
    _validate_registry_response(response)
    return response.models or []


async def model_registry_search(
    transport: Transport,
    *,
    filter: str | None = None,
    engine: str | None = None,
    quantization: str | None = None,
    addon: str | None = None,
    model_type: str | None = None,
) -> list[ModelRegistrySearchResponseModelsItem]:
    """`model_type` is an accepted alias for `addon`, mirroring JS's
    `modelRegistrySearch` — if both are given, `model_type` wins."""
    payload: dict[str, Any] = {"type": "modelRegistrySearch"}
    if filter is not None:
        payload["filter"] = filter
    if engine is not None:
        payload["engine"] = engine
    if quantization is not None:
        payload["quantization"] = quantization
    resolved_addon = model_type if model_type is not None else addon
    if resolved_addon is not None:
        payload["addon"] = resolved_addon

    request = ModelRegistrySearchRequest.model_validate(payload)
    response = ModelRegistrySearchResponse.model_validate(
        await transport.call(_dump(request))
    )
    _validate_registry_response(response)
    return response.models or []


async def model_registry_get_model(
    transport: Transport, registry_path: str, registry_source: str
) -> ModelRegistryGetModelResponseModel:
    request = ModelRegistryGetModelRequest.model_validate(
        {
            "type": "modelRegistryGetModel",
            "registryPath": registry_path,
            "registrySource": registry_source,
        }
    )
    response = ModelRegistryGetModelResponse.model_validate(
        await transport.call(_dump(request))
    )
    _validate_registry_response(
        response, f"Model not found: {registry_source}/{registry_path}"
    )
    assert response.model is not None
    return response.model


async def delete_cache(
    transport: Transport,
    *,
    all: bool | None = None,
    auto: bool | None = None,
    kv_cache_key: str | None = None,
    model_id: str | None = None,
    model_src: str | None = None,
) -> dict[str, bool]:
    """Delete KV cache files, or a registry model's cached download.

    ``all`` wipes the cache root, caller-owned named caches included. ``auto``
    reclaims only the engine-generated automatic caches that no request is
    using, covering the whole cache directory — which is shared by every QVAC
    process under the same home directory. ``kv_cache_key`` targets one key,
    optionally narrowed to one ``model_id``. ``model_src`` takes a
    ``registry://`` source and deletes its cached files plus the registry
    blocks a cancelled or failed download kept for resume.
    """
    if all:
        payload: dict[str, Any] = {"type": "deleteCache", "all": True}
    elif auto:
        payload = {"type": "deleteCache", "auto": True}
    elif model_src is not None:
        payload = {"type": "deleteCache", "modelSrc": model_src}
    elif kv_cache_key is not None:
        payload = {"type": "deleteCache", "kvCacheKey": kv_cache_key}
        if model_id is not None:
            payload["modelId"] = model_id
    else:
        raise InvalidDeleteCacheParamsError()

    request = DeleteCacheRequest.model_validate(payload)
    response = DeleteCacheResponse.model_validate(await transport.call(_dump(request)))
    if not response.success and response.error:
        raise DeleteCacheFailedError(response.error)
    return {"success": response.success}
