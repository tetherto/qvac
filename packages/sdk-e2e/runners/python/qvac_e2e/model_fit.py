from __future__ import annotations

import json
from typing import Any

from tetherto.qvac_sdk import assess_model_fit, load_model
from tetherto.qvac_sdk.errors import QvacError

from .resources import _resolve
from .result import StepResult
from .validation import validate

_GIB = 1024**3
_DEFAULT_SETTINGS = {"strategy": "use-free-memory"}
_LLAMA_MODEL_TYPES = {"llamacpp-completion", "llamacpp-embedding"}
_SNAKE = {"strategy": "strategy", "reserveBytes": "reserve_bytes"}


def _candidate(source: dict[str, Any]) -> dict[str, Any]:
    candidate = {"model_src": source["modelSrc"], "model_type": source.get("modelType")}
    if source.get("modelConfig") is not None:
        candidate["model_config"] = _resolve(source["modelConfig"])
    return candidate


def _settings_kwargs(check: dict[str, Any]) -> dict[str, Any]:
    return {_SNAKE[key]: value for key, value in check.items()}


def _pinned_to_cpu(source: dict[str, Any]) -> bool:
    if source.get("modelType") not in _LLAMA_MODEL_TYPES:
        return False
    device = (source.get("modelConfig") or {}).get("device")
    return isinstance(device, str) and device.lower() == "cpu"


def _expected_limit(
    pool: dict[str, Any], settings: dict[str, Any]
) -> tuple[int | None, int | None]:
    """The pool's reserve, `reserveBytes` or the smaller of 1 GiB and 10% of its
    figure, and the limit that leaves."""
    if settings["strategy"] == "use-free-memory":
        base = pool.get("freeBytes")
    else:
        base = pool.get("totalBytes")
    if base is None:
        return None, None
    reserve = settings.get("reserveBytes")
    if reserve is None:
        reserve = min(_GIB, int(base * 0.1))
    return reserve, max(0, base - reserve)


def _expected_verdict(answer: dict[str, Any]) -> str:
    pools = answer["pools"]
    if any(
        pool.get("limitBytes") is not None and pool["usedBytes"] > pool["limitBytes"]
        for pool in pools
    ):
        return "does-not-fit"
    unmeasured = (
        not pools
        or any(model["status"] == "unknown" for model in answer["models"])
        or any(pool.get("limitBytes") is None for pool in pools)
    )
    return "unknown" if unmeasured else "fits"


def _judged_checks(answer: dict[str, Any], settings: dict[str, Any]) -> dict[str, bool]:
    reported = answer["settings"]
    return {
        "settingsReported": reported["strategy"] == settings["strategy"]
        and reported.get("reserveBytes") == settings.get("reserveBytes"),
        "availableFollowsSettings": all(
            (pool.get("reserveBytes"), pool.get("limitBytes"))
            == _expected_limit(pool, reported)
            for pool in answer["pools"]
        ),
        "verdictFollowsPools": answer["verdict"] == _expected_verdict(answer),
    }


async def model_fit_invalid_settings(
    resources: Any, params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    candidate = _candidate(resources.source_of(params["dep"]))
    wrong: list[str] = []
    for check in params["invalid"]:
        key = next(iter(check))
        try:
            await assess_model_fit(
                resources.transport, models=[candidate], **_settings_kwargs(check)
            )
            wrong.append(f"{json.dumps(check)} was accepted")
        except QvacError as error:
            if key not in str(error) and _SNAKE[key] not in str(error):
                wrong.append(f"{json.dumps(check)} failed with: {error}")
    if wrong:
        return StepResult.fail(f"Invalid settings mishandled: {'; '.join(wrong)}")
    return validate(
        f"dep={params['dep']}, refused {len(params['invalid'])} invalid settings",
        expectation,
    )


async def model_fit_refuse_load(
    resources: Any, params: dict[str, Any], expectation: dict[str, Any]
) -> StepResult:
    dep = params["dep"]
    check = params["check"]
    source = resources.source_of(dep)
    candidate = _candidate(source)
    response = await assess_model_fit(
        resources.transport, models=[candidate], **_settings_kwargs(check)
    )
    answer = response.model_dump(mode="json", by_alias=True, exclude_none=True)
    checks = _judged_checks(answer, {**_DEFAULT_SETTINGS, **check})
    summary = (
        f"dep={dep}, verdict={answer['verdict']}, pools={json.dumps(answer['pools'])}, "
        f"checks={json.dumps(checks)}"
    )
    if not all(checks.values()):
        return StepResult.fail(f"Assessment mismatch: {summary}")

    if _pinned_to_cpu(source):
        if answer["verdict"] != "unknown":
            return StepResult.fail(
                f"A CPU load answered {answer['verdict']}, owed unknown"
            )
        return validate(f"{summary}, cpu=True", expectation)

    if answer["verdict"] != "does-not-fit":
        return StepResult.fail(f"The assessment did not refuse: {summary}")

    # A load of a resident model shares it without a fit check.
    await resources.evict(dep)
    try:
        model_id = await load_model(
            resources.transport,
            model_src=candidate["model_src"],
            model_type=candidate["model_type"],
            model_config=candidate.get("model_config"),
            model_fit={"policy": "refuse", **_settings_kwargs(check)},
        )
    except QvacError as error:
        if error.name != "MODEL_FIT_REFUSED" or "available" not in str(error):
            return StepResult.fail(f"Unexpected load error: {error.name}: {error}")
        return validate(f"{summary}, refused: {error}", expectation)
    resources.adopt_test_load(model_id)
    return StepResult.fail(f"The load under refuse was not stopped: {summary}")
