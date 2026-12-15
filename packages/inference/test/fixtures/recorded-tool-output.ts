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
  }
]
