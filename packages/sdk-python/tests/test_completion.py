"""Unit tests for tetherto.qvac_sdk.completion: the CompletionRun handles and the
buildFinalFromEvents fold (content/thinking aggregation, tool-call handler
attachment, cache normalization, error and cancellation contracts) over a
fake transport."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from tetherto.qvac_sdk import (
    CompletionFinal,
    ToolCall,
    completion,
    normalize_assistant_cache_content,
)
from tetherto.qvac_sdk._completion import _fold_events, extract_assistant_reasoning
from tetherto.qvac_sdk.errors import CompletionFailedError, InferenceCancelledError


class FakeTransport:
    def __init__(self, stream_items=None):
        self.stream_items = stream_items or []
        self.sent: Any = None

    async def call(self, payload):
        raise NotImplementedError

    async def call_stream(self, payload):
        self.sent = payload
        for item in self.stream_items:
            yield item

    async def call_duplex(self, payload, up):
        raise NotImplementedError
        yield


def _chunk(events: list[dict[str, Any]], done: bool = False) -> dict[str, Any]:
    return {"type": "completionStream", "events": events, "done": done}


def _delta(seq: int, text: str, type: str = "contentDelta") -> dict[str, Any]:
    return {"type": type, "seq": seq, "text": text}


def _done(seq: int, **extra: Any) -> dict[str, Any]:
    return {"type": "completionDone", "seq": seq, **extra}


# ---- cache normalization -----------------------------------------------------


def test_normalize_strips_think_blocks_and_unclosed_tail():
    assert (
        normalize_assistant_cache_content("<think>plan</think>Hello <Think>x</Think>!")
        == "Hello !"
    )
    assert normalize_assistant_cache_content("Answer.<think>oops cut of") == "Answer."
    assert normalize_assistant_cache_content("  plain  ") == "plain"


def test_extract_reasoning_reads_think_and_inkling_blocks():
    assert extract_assistant_reasoning("<think>\nplan\n</think>\n\nParis.") == "plan"
    assert (
        extract_assistant_reasoning("<think>a</think>\n<THINK> b </THINK>y") == "a\n\nb"
    )
    assert (
        extract_assistant_reasoning("<think>a</think>Wrap it in <think>b</think>.")
        == "a"
    )
    assert extract_assistant_reasoning("<think>cut off") == "cut off"
    assert extract_assistant_reasoning("Paris.") == ""
    assert (
        extract_assistant_reasoning(
            "<|message_model|><|content_thinking|>Recall.<|end_message|>"
            "<|message_model|><|content_text|>Paris<|end_message|>"
        )
        == "Recall."
    )
    assert (
        extract_assistant_reasoning("<think>a</think><think>open", closed_only=True)
        == "a"
    )


def test_cut_off_turn_keeps_its_open_reasoning():
    raw = "<think>\nStill weighing it"
    events = [
        SimpleNamespace(type="contentDelta", text=raw),
        SimpleNamespace(
            type="completionDone",
            raw=SimpleNamespace(full_text=raw),
            stop_reason="length",
        ),
    ]
    final, _, _ = _fold_events(events, {})
    assert final.assistant_reasoning == "Still weighing it"


def test_open_block_call_turn_sends_no_captured_thinking_back():
    markup = "<tool_call>\n<function=get_weather>\n</function>\n</tool_call>"
    raw = f"<think>\nNeed weather.\n{markup}\nSunny."
    call = SimpleNamespace(
        id="c1", name="get_weather", arguments=SimpleNamespace(root={}), raw=markup
    )
    events = [
        SimpleNamespace(type="thinkingDelta", text=f"Need weather.\n{markup}\nSunny."),
        SimpleNamespace(type="toolCall", call=call),
        SimpleNamespace(type="contentDelta", text="Sunny."),
        SimpleNamespace(
            type="completionDone", raw=SimpleNamespace(full_text=raw), stop_reason="eos"
        ),
    ]
    final, _, _ = _fold_events(events, {})
    assert final.assistant_reasoning is None


def test_calls_made_from_a_closed_block_stay_out_of_the_reasoning():
    markup = "<tool_call>\n<function=get_weather>\n</function>\n</tool_call>"
    raw = f"<think>\nTwo cities.\n{markup}\n</think>\n\nChecking."
    call = SimpleNamespace(
        id="c1", name="get_weather", arguments=SimpleNamespace(root={}), raw=markup
    )
    events = [
        SimpleNamespace(type="thinkingDelta", text="Two cities."),
        SimpleNamespace(type="toolCall", call=call),
        SimpleNamespace(type="contentDelta", text="Checking."),
        SimpleNamespace(
            type="completionDone", raw=SimpleNamespace(full_text=raw), stop_reason="eos"
        ),
    ]
    final, _, _ = _fold_events(events, {})
    assert final.assistant_reasoning == "Two cities."


# ---- run handles ----------------------------------------------------------------


@pytest.mark.parametrize("prefill", [None, False, True])
async def test_prefill_forwarding_and_empty_completion(prefill):
    transport = FakeTransport(
        [
            _chunk(
                [
                    {
                        "type": "completionStats",
                        "seq": 0,
                        "stats": {"generatedTokens": 0},
                    },
                    _done(1),
                ],
                done=True,
            )
        ]
    )
    run = completion(
        transport,
        model_id="m",
        history=[{"role": "system", "content": "Hi"}],
        kv_cache="prime",
        prefill=prefill,
    )
    result = await run.final
    assert result.content_text == ""
    assert result.tool_calls == []
    assert result.stats.generated_tokens == 0
    assert transport.sent["kvCache"] == "prime"
    assert transport.sent.get("prefill") is prefill
    if prefill is None:
        assert "prefill" not in transport.sent


async def test_completion_aggregates_content_thinking_and_stats():
    transport = FakeTransport(
        stream_items=[
            _chunk([_delta(0, "Hel"), _delta(1, "lo")]),
            _chunk([_delta(2, " world", type="thinkingDelta")]),
            _chunk(
                [
                    {
                        "type": "completionStats",
                        "seq": 3,
                        "stats": {"generatedTokens": 5},
                    },
                    _done(
                        4,
                        stopReason="eos",
                        raw={"fullText": "<think> world</think>Hello"},
                    ),
                ],
                done=True,
            ),
        ]
    )
    run = completion(
        transport, model_id="m-1", history=[{"role": "user", "content": "hi"}]
    )
    events = [event async for event in run.events]
    assert [event.type for event in events] == [
        "contentDelta",
        "contentDelta",
        "thinkingDelta",
        "completionStats",
        "completionDone",
    ]
    final = await run.final
    assert isinstance(final, CompletionFinal)
    assert final.content_text == "Hello"
    assert final.thinking_text == " world"
    assert final.stats.generated_tokens == 5
    assert final.raw_full_text == "<think> world</think>Hello"
    # Cache string strips the think block out of the raw text.
    assert final.cacheable_assistant_content == "Hello"
    assert final.assistant_reasoning == "world"
    assert final.stop_reason == "eos"
    assert await run.text() == "Hello"
    assert transport.sent["requestId"] == run.request_id


async def test_tool_calls_get_invokable_handlers_and_no_cache_content():
    async def lookup(args: dict[str, Any]) -> Any:
        return {"temp": 22, "city": args["city"]}

    transport = FakeTransport(
        stream_items=[
            _chunk(
                [
                    {
                        "type": "toolCall",
                        "seq": 0,
                        "call": {
                            "id": "call-1",
                            "name": "get_weather",
                            "arguments": {"city": "Tokyo"},
                        },
                    },
                    _done(1, stopReason="eos"),
                ],
                done=True,
            )
        ]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "weather?"}],
        tools=[
            {
                "name": "get_weather",
                "description": "Get current weather",
                "parameters": {
                    "type": "object",
                    "properties": {"city": {"type": "string"}},
                    "required": ["city"],
                },
                "handler": lookup,
            }
        ],
    )
    final = await run.final
    assert len(final.tool_calls) == 1
    call = final.tool_calls[0]
    assert isinstance(call, ToolCall)
    assert call.name == "get_weather" and call.arguments == {"city": "Tokyo"}
    assert call.has_handler
    assert await call.invoke() == {"temp": 22, "city": "Tokyo"}
    # Tool-call turns can't be auto-cached.
    assert final.cacheable_assistant_content is None
    # The wire tools were sent in full Tool shape without the handler.
    sent_tool = transport.sent["tools"][0]
    assert sent_tool["type"] == "function"
    assert "handler" not in sent_tool


async def test_deferred_tool_fields_survive_the_simplified_form():
    transport = FakeTransport(
        stream_items=[_chunk([_done(0, stopReason="eos")], done=True)]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[
            {
                "name": "create_issue",
                "description": "Open a new issue on a repository",
                "parameters": {"type": "object", "properties": {}},
                "deferLoading": True,
                "group": "github",
            }
        ],
    )
    await run.final

    sent_tool = transport.sent["tools"][0]
    assert sent_tool["type"] == "function"
    assert sent_tool["deferLoading"] is True
    assert sent_tool["group"] == "github"


async def test_error_done_rejects_final_and_events_raise():
    transport = FakeTransport(
        stream_items=[
            _chunk(
                [_done(0, stopReason="error", error={"message": "addon exploded"})],
                done=True,
            )
        ]
    )
    run = completion(
        transport, model_id="m-1", history=[{"role": "user", "content": "x"}]
    )
    with pytest.raises(CompletionFailedError, match="addon exploded"):
        _ = [event async for event in run.events]
    with pytest.raises(CompletionFailedError):
        await run.final


async def test_cancelled_done_ends_events_normally_but_rejects_final():
    transport = FakeTransport(
        stream_items=[
            _chunk([_delta(0, "partial ")]),
            _chunk([_done(1, stopReason="cancelled")], done=True),
        ]
    )
    run = completion(
        transport, model_id="m-1", history=[{"role": "user", "content": "x"}]
    )
    events = [event async for event in run.events]
    # Events end normally: the consumer sees the cancelled completionDone.
    assert events[-1].type == "completionDone"
    with pytest.raises(InferenceCancelledError) as excinfo:
        await run.final
    assert excinfo.value.partial_text == "partial "
    assert excinfo.value.request_id == run.request_id


async def test_final_resolves_even_when_events_never_consumed():
    transport = FakeTransport(
        stream_items=[_chunk([_delta(0, "hi"), _done(1, stopReason="eos")], done=True)]
    )
    run = completion(
        transport, model_id="m-1", history=[{"role": "user", "content": "x"}]
    )
    final = await run.final
    assert final.content_text == "hi"


async def test_invoke_without_handler_raises():
    call = ToolCall(id="c", name="ghost", arguments={})
    assert not call.has_handler
    with pytest.raises(CompletionFailedError, match="no handler"):
        await call.invoke()


# ---- worker-orchestrated completion --------------------------------------------


def _orch(**fields: Any) -> dict[str, Any]:
    return {"type": "completionOrchestrate", **fields}


class OrchestratingFakeTransport:
    """Plays the worker's side of the tool loop: emits a turn-0 tool call,
    asks for the callback, waits for the client's upstream result line, then
    produces the final answer turn."""

    def __init__(self):
        self.sent: Any = None
        self.received: list[dict[str, Any]] = []

    async def call(self, payload):
        raise NotImplementedError

    async def call_stream(self, payload):
        raise NotImplementedError
        yield

    async def call_duplex(self, payload, up):
        import json

        self.sent = payload
        up_iter = aiter(up)
        yield _orch(
            turn=0,
            events=[
                {
                    "type": "toolCall",
                    "seq": 0,
                    "call": {
                        "id": "call-1",
                        "name": "get_weather",
                        "arguments": {"city": "Tokyo"},
                    },
                },
                _done(1, stopReason="eos", raw={"fullText": "<call get_weather>"}),
            ],
        )
        yield _orch(
            turn=0,
            toolCallback={
                "callId": "call-1",
                "name": "get_weather",
                "arguments": {"city": "Tokyo"},
            },
        )
        self.received.append(json.loads(await anext(up_iter)))
        yield _orch(
            turn=1,
            events=[
                _delta(0, "22C."),
                _done(1, stopReason="eos", raw={"fullText": "22C."}),
            ],
        )
        yield _orch(done=True)


WEATHER_TOOL = {
    "name": "get_weather",
    "description": "Get current weather",
    "parameters": {
        "type": "object",
        "properties": {"city": {"type": "string"}},
        "required": ["city"],
    },
}


async def test_orchestrate_prefill_forwards_cache_without_callbacks():
    from tetherto.qvac_sdk._completion import completion_orchestrate

    class PrefillTransport(OrchestratingFakeTransport):
        async def call_duplex(self, payload, up):
            self.sent = payload
            yield _orch(turn=0, events=[_done(0)])
            yield _orch(done=True)

    transport = PrefillTransport()
    run = completion_orchestrate(
        transport,
        model_id="m",
        history=[{"role": "system", "content": "Hi"}],
        tools=[],
        kv_cache="prime",
        prefill=True,
    )
    final = await run.final
    assert final.content_text == ""
    assert final.tool_calls == []
    assert transport.sent["prefill"] is True
    assert transport.sent["kvCache"] == "prime"
    assert transport.received == []


async def test_orchestrate_runs_handler_and_folds_final_turn():
    from tetherto.qvac_sdk._completion import completion_orchestrate

    seen_args: list[dict[str, Any]] = []

    async def handler(args: dict[str, Any]) -> Any:
        seen_args.append(args)
        return {"temp": 22}

    transport = OrchestratingFakeTransport()
    run = completion_orchestrate(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "weather in Tokyo?"}],
        tools=[{**WEATHER_TOOL, "handler": handler}],
    )
    events = [event async for event in run.events]
    final = await run.final

    assert seen_args == [{"city": "Tokyo"}]
    assert transport.received == [{"callId": "call-1", "result": {"temp": 22}}]
    # Events surface every turn; final folds only the last (the answer).
    assert any(event.type == "toolCall" for event in events)
    assert final.content_text == "22C."
    assert final.tool_calls == []
    assert transport.sent["tools"][0]["name"] == "get_weather"
    assert "handler" not in transport.sent["tools"][0]


async def test_orchestrate_handler_error_is_reported_upstream():
    from tetherto.qvac_sdk._completion import completion_orchestrate

    async def handler(args: dict[str, Any]) -> Any:
        raise RuntimeError("api down")

    transport = OrchestratingFakeTransport()
    run = completion_orchestrate(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "weather?"}],
        tools=[{**WEATHER_TOOL, "handler": handler}],
    )
    final = await run.final
    assert transport.received == [{"callId": "call-1", "error": "api down"}]
    assert final.content_text == "22C."


async def test_orchestrate_requires_handlers_for_every_tool():
    from tetherto.qvac_sdk._completion import completion_orchestrate

    with pytest.raises(CompletionFailedError, match="missing.*get_weather"):
        completion_orchestrate(
            OrchestratingFakeTransport(),
            model_id="m-1",
            history=[{"role": "user", "content": "x"}],
            tools=[WEATHER_TOOL],
        )


async def test_deferred_tool_fields_accept_the_snake_case_alias():
    transport = FakeTransport(
        stream_items=[_chunk([_done(0, stopReason="eos")], done=True)]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[
            {
                "name": "create_issue",
                "description": "Open a new issue on a repository",
                "parameters": {"type": "object", "properties": {}},
                "defer_loading": True,
            }
        ],
    )
    await run.final

    assert transport.sent["tools"][0]["deferLoading"] is True


async def test_deferred_tool_alias_is_mapped_on_the_wire_form():
    transport = FakeTransport(
        stream_items=[_chunk([_done(0, stopReason="eos")], done=True)]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[
            {
                "type": "function",
                "name": "create_issue",
                "description": "Open a new issue on a repository",
                "parameters": {"type": "object", "properties": {}},
                "defer_loading": True,
            }
        ],
    )
    await run.final

    sent_tool = transport.sent["tools"][0]
    assert sent_tool["deferLoading"] is True
    assert "defer_loading" not in sent_tool


_DEFERRED_TOOL = {
    "name": "create_issue",
    "description": "Open a new issue on a repository",
    "parameters": {"type": "object", "properties": {}},
    "defer_loading": True,
}


@pytest.mark.parametrize(
    "tool_search",
    [
        {"defaultLimit": 2, "maxLimit": 5},
        {"default_limit": 2, "max_limit": 5},
    ],
)
async def test_tool_search_limits_reach_the_wire(tool_search):
    transport = FakeTransport(
        stream_items=[_chunk([_done(0, stopReason="eos")], done=True)]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[_DEFERRED_TOOL],
        tool_search=tool_search,
    )
    await run.final

    assert transport.sent["toolSearch"] == {"defaultLimit": 2, "maxLimit": 5}


async def test_without_tool_search_no_limits_are_sent():
    transport = FakeTransport(
        stream_items=[_chunk([_done(0, stopReason="eos")], done=True)]
    )
    run = completion(
        transport,
        model_id="m-1",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[_DEFERRED_TOOL],
    )
    await run.final

    assert "toolSearch" not in transport.sent


@pytest.mark.parametrize(
    "tool_search",
    [{"defaultLimit": 0}, {"max_limit": -1}, {"limit": 3}, {"maxLimit": 1.5}],
)
def test_invalid_tool_search_limits_are_rejected(tool_search):
    with pytest.raises(ValueError):
        completion(
            FakeTransport(),
            model_id="m-1",
            history=[{"role": "user", "content": "open an issue"}],
            tools=[_DEFERRED_TOOL],
            tool_search=tool_search,
        )


async def test_orchestrate_forwards_tool_search_limits():
    from tetherto.qvac_sdk._completion import completion_orchestrate

    class LimitsTransport(OrchestratingFakeTransport):
        async def call_duplex(self, payload, up):
            self.sent = payload
            yield _orch(turn=0, events=[_done(0)])
            yield _orch(done=True)

    async def create_issue(arguments):
        return {"ok": True}

    transport = LimitsTransport()
    run = completion_orchestrate(
        transport,
        model_id="m",
        history=[{"role": "user", "content": "open an issue"}],
        tools=[{**_DEFERRED_TOOL, "handler": create_issue}],
        tool_search={"default_limit": 1, "max_limit": 2},
    )
    await run.final
    assert transport.sent["toolSearch"] == {"defaultLimit": 1, "maxLimit": 2}


@pytest.mark.parametrize(
    ("first", "second", "owner"),
    [
        ({"deferLoading": True}, {"deferLoading": True}, "first"),
        ({"defer_loading": True}, {}, "second"),
        ({}, {"deferLoading": True}, "first"),
    ],
)
def test_tools_sharing_a_name_run_the_declared_one(first, second, owner):
    from tetherto.qvac_sdk._completion import _normalize_tools

    async def run_first(arguments):
        return "first"

    async def run_second(arguments):
        return "second"

    _, handlers = _normalize_tools(
        [
            {"name": "send", "handler": run_first, **first},
            {"name": "send", "handler": run_second, **second},
        ]
    )
    expected = run_first if owner == "first" else run_second
    assert handlers == {"send": expected}


def test_a_declared_tool_without_a_handler_does_not_borrow_one():
    from tetherto.qvac_sdk._completion import _normalize_tools

    async def other(arguments):
        return "other"

    deferred = {"name": "send", "handler": other, "deferLoading": True}
    assert _normalize_tools([deferred, {"name": "send"}])[1] == {}
    assert _normalize_tools([{"name": "send"}, deferred])[1] == {}


def test_cacheable_content_is_the_inkling_answer():
    think = "<|message_model|><|content_thinking|>Recall.<|end_message|>"

    def answer(text: str) -> str:
        return f"<|message_model|><|content_text|>{text}<|end_message|>"

    cases = [
        (think + answer("Paris"), "Paris"),
        (think + answer("A") + "\n" + answer("B"), "A\nB"),
        (
            "<|message_model|><|content_thinking|>Use <|content_text|>secret plan<|end_message|>"
            + answer("Paris"),
            "Paris",
        ),
        (think + "<|message_model|><|content_text|>Partial\n", "Partial"),
        (
            "<|message_model|><|content_thinking|>Greet them." + answer("Hello!"),
            "Hello!",
        ),
        ("<|message_model|><|content_text|>A" + answer("B"), "AB"),
        (
            '<|message_model|>web_search<|content_invoke_tool_json|>{"name":"web_search"}'
            + answer("Done"),
            "",
        ),
        ("The header is <|message_model|>.", "The header is <|message_model|>."),
    ]
    for raw, expected in cases:
        assert normalize_assistant_cache_content(raw) == expected
