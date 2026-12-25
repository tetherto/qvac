import type { ToolDialect } from '@/schemas'

/**
 * Raw output of real models, one per tool-call family, printed by
 * `scripts/record-tool-output.js`: covers formats whose models are too heavy
 * for CI. `raw` answers the script's prompts: the weather in Paris, in Tokyo
 * and Paris, and whether 391 is prime (no tools). `parallelCalls`: both calls
 * came in one turn. `reasons`: the model wrote reasoning before the answer.
 */
export type RecordedToolOutput = {
  file: string
  architecture: string
  dialect: ToolDialect
  addon: string
  recordedOn: string
  platform: string
  parallelCalls: boolean
  reasons: boolean
  raw: { toolCall: string; parallelToolCalls: string; thinking: string }
}

export const RECORDED_TOOL_OUTPUT: RecordedToolOutput[] = [
  {
    file: 'Inkling-2-Mini-UD-Q4_K_M.gguf',
    architecture: 'inkling2_loop',
    dialect: 'inkling',
    addon: '@qvac/llm-llamacpp@0.74.1',
    recordedOn: '2026-12-03',
    platform: 'darwin-arm64',
    parallelCalls: true,
    reasons: true,
    raw: {
      toolCall:
        '<|message_model|><|content_thinking|>The user asks for the weather in Paris right now. Need use get_weather with city Paris. Need answer likely concise after tool returns. We should call the tool.<|end_message|><|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Paris"}}<|end_message|>',
      parallelToolCalls:
        '<|message_model|><|content_thinking|>The user asks for weather in Tokyo and Paris. We need answer using get_weather tool. Need call get_weather for Tokyo and Paris. They are independent; can call both in parallel. Then provide answer. We have tool. Let\'s call.<|end_message|><|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Tokyo"}}<|end_message|><|message_model|>get_weather<|content_invoke_tool_json|>{"name":"get_weather","args":{"city":"Paris"}}<|end_message|>',
      thinking:
        '<|message_model|><|content_thinking|>The user asks: Is 391 a prime number? Answer yes or no and why briefly.\n\nNeed determine factorization. 391 / 17 = 23? 17*23 = 391 (17*20=340 +17*3=51 total 391). Yes composite. Also check sqrt(391) ~19.77, primes up to 19: 2 no,3 digits sum 13 no,5 no,7 7*55=385 +? 7*56=392 no,11 11*35=385+6 no,13 13*30=390+1 no,17 17*23=391 yes. So composite. Answer: No. Provide brief reason. Ensure not too verbose. Could mention 391=17×23. Need answer yes/no and why. Final concise.<|end_message|><|message_model|><|content_text|>No. 391 = 17 × 23, so it has factors other than 1 and itself.<|end_message|>'
    }
  },
  {
    file: 'LFM2.5-1.2B-Instruct-Q4_K_M.gguf',
    architecture: 'lfm2',
    dialect: 'pythonic',
    addon: '@qvac/llm-llamacpp@0.74.1',
    recordedOn: '2026-12-03',
    platform: 'darwin-arm64',
    parallelCalls: true,
    reasons: false,
    raw: {
      toolCall: '<|tool_call_start|>[get_weather(city="Paris")]<|tool_call_end|>',
      parallelToolCalls:
        '<|tool_call_start|>[get_weather(city="Tokyo"), get_weather(city="Paris")]<|tool_call_end|>',
      thinking: 'No.  \n391 can be factored into 17 × 23, so it is not a prime number.'
    }
  },
  {
    file: 'gpt-oss-20b-Q4_K_M.gguf',
    architecture: 'gpt-oss',
    dialect: 'harmony',
    addon: '@qvac/llm-llamacpp@0.74.1',
    recordedOn: '2026-12-03',
    platform: 'darwin-arm64',
    parallelCalls: false,
    reasons: true,
    raw: {
      toolCall:
        '<|channel|>analysis<|message|>User asks: "What\'s the weather in Paris right now?" We need to call the function get_weather with city = "Paris". We need to do so via the function call.<|end|><|start|>assistant<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Paris"}<|call|>',
      parallelToolCalls:
        '<|channel|>analysis<|message|>We need to call function get_weather for Tokyo and Paris.<|end|><|start|>assistant<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Tokyo"}<|call|>',
      thinking:
        "<|channel|>analysis<|message|>The user asks: \"Is 391 a prime number? Answer yes or no and why, briefly.\" So need to determine if 391 is prime. Let's check divisibility. 391 mod small primes: 391/7 = 55.857... 7*55=385, remainder 6. 391/17? 17*23=391. Actually 17*23 = 391. So 391 = 17*23. So not prime. So answer: no, it's composite because it's product of 17 and 23. Provide brief explanation.<|end|><|start|>assistant<|channel|>final<|message|>No. 391 = 17 × 23, so it has non‑trivial divisors and is not a prime number."
    }
  },
  {
    file: 'Llama-3.2-1B-Instruct-Q4_0.gguf',
    architecture: 'llama',
    dialect: 'hermes',
    addon: '@qvac/llm-llamacpp@0.77.0',
    recordedOn: '2026-12-07',
    platform: 'darwin-arm64',
    parallelCalls: true,
    reasons: false,
    raw: {
      toolCall: '{"name": "get_weather", "parameters": {"city": "Paris"}}',
      parallelToolCalls:
        '{"name": "get_weather", "parameters": {"city": "Tokyo"}}; {"name": "get_weather", "parameters": {"city": "Paris"}}',
      thinking:
        'No.\n\n391 is not a prime number because it has factors other than 1 and itself, specifically 17 and 23.'
    }
  },
  {
    file: 'Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf',
    architecture: 'muse-glimmer',
    dialect: 'glimmer',
    addon: '@qvac/llm-llamacpp@0.82.0',
    recordedOn: '2026-12-25',
    platform: 'darwin-arm64',
    parallelCalls: true,
    reasons: true,
    raw: {
      toolCall:
        ' to=self<|message|>We need to answer: What\'s the weather in Paris right now?\n\nWe have a tool get_weather with city parameter.\n\nWe should call it.\n\nProbably need to use tool.\n\nWe must follow format: invoke function.\n\nEmit to get_weather recipient? Valid recipients: "self", "commentary", "[func_name] (e.g., get_weather)", "user".\n\nSo recipient should be "get_weather".\n\nContent is XML invocation.\n\n<|eom|><|start|>assistant to=commentary<|message|>I\'ll check the current weather in Paris for you.<|eom|><|start|>assistant to=get_weather<|message|><atem:function_calls>\n<atem:invoke name="get_weather">\n<atem:parameter name="city">Paris</atem:parameter>\n</atem:invoke>\n</atem:function_calls>',
      parallelToolCalls:
        ' to=self<|message|>We need to answer: What\'s the weather in Tokyo and in Paris?\n\nWe have tool get_weather. Need to call for Tokyo and Paris. They are independent, so we can make parallel tool calls.\n\nWe need to emit them across separate messages in same assistant turn, one per message.\n\nFormat: recipient is function name: "get_weather"\n\nWe need to invoke.\n\nFirst message: commentary? Probably we should say something? The instructions: Valid recipients: "self", "commentary", "[func_name] (e.g., get_weather)", "user".\n\nSo we need to do parallel tool calls. Emit them across separate messages in same assistant turn.\n\nSo we should send two messages, each with get_weather invocation.\n\nProbably first a commentary? But that might break parallelism? Typically you can send commentary then tool calls? Safer to just send tool calls directly, maybe two messages.\n\nThe system expects tool outputs next.\n\nLet\'s do:\n\n<|eom|><|start|>assistant to=commentary<|message|>I\'ll check the current weather for both Tokyo and Paris.<|eom|><|start|>assistant to=get_weather<|message|><atem:function_calls>\n<atem:invoke name="get_weather">\n<atem:parameter name="city">Tokyo</atem:parameter>\n</atem:invoke>\n</atem:function_calls><|eom|><|start|>assistant to=get_weather<|message|><atem:function_calls>\n<atem:invoke name="get_weather">\n<atem:parameter name="city">Paris</atem:parameter>\n</atem:invoke>\n</atem:function_calls>',
      thinking:
        ' to=self<|message|>We need to answer: Is 391 a prime number? Answer yes or no and why, briefly.\n\nWe need to determine primality of 391.\n\n391 = ? 391 / 17 = 23. Indeed 17*23 = 391. 17*20=340, 17*3=51, total 391. Yes.\n\nSo not prime. It\'s composite.\n\nAnswer: No, because 391 = 17 × 23.\n\nBriefly.\n\nProbably just that.\n\nUser asks: Is 391 a prime number? Answer yes or no and why, briefly.\n\nThus answer: No, 391 = 17 × 23.\n\nThat\'s it.\n\nBut need to consider: Is there any trick? Maybe the system expects something? This seems trivial. Possibly test of reasoning? Possibly user wants simple answer.\n\nWe should answer succinctly.\n\nProbably "No, because 391 = 17 × 23."\n\nThat satisfies.\n\nCould there be nuance? Prime number definition: >1 with only divisors 1 and itself. 391 has divisors.\n\nYes.\n\nWe should output just that.\n\nMake sure formatting simple.\n\nProbably no extra fluff.\n\nPotential instruction: Answer yes or no and why, briefly.\n\nThus final answer: No, 391 = 17 × 23.\n\nDone.\n\nCheck if any hidden instruction? The system says "You are Muse Spark, a friendly AI Assistant." No special constraints.\n\nProbably answer straightforward.\n\nWe must not overthink.\n\nProbably ensure not to add extra paragraphs? Brief.\n\nThus final output: No, because 391 = 17 × 23.\n\nThat\'s best.\n\nPotential alternative: No. 391 is divisible by 17 (and 23).\n\nEither fine.\n\nProbably answer: No — 391 = 17 × 23.\n\nDone.\n\nShould we consider capitalization? Fine.\n\nMake final answer concise.\n\nProbably user testing hallucination? Some models might think 391 is prime? Actually 391 looks prime-ish. But it\'s 17*23.\n\nYes.\n\nAnswer.\n\nWe need to produce final channel.<|eom|><|start|>assistant to=user<|message|>No, because 391 = 17 × 23.'
    }
  }
]
