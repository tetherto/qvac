// Muse Glimmer: reasoning, answers, tool calls and image input on the real model.
import type { Step, TestDefinition } from '@qvac/test-suite'

const DEPENDENCY = 'llm-glimmer'
const GENERATION = { temperature: 0, seed: 42, predict: 4096 }

// Glimmer's message headers, control tokens and call tags, none of which may reach a caller.
const NO_MARKUP = '(?![\\s\\S]*(?:<\\||\\bto=(?:self|user|commentary)|</?atem:))'
const withoutMarkup = (text = '') => ({
  validation: 'regex' as const,
  pattern: `^${NO_MARKUP}[\\s\\S]*${text}`
})

const user = (content: string) => ({ role: 'user', content })

const WEATHER_TOOL = {
  type: 'function',
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'City name' } },
    required: ['city']
  }
}

const BOOKING_TOOL = {
  type: 'function',
  name: 'book_table',
  description: 'Book a restaurant table',
  parameters: {
    type: 'object',
    properties: {
      restaurant: { type: 'string' },
      guests: { type: 'integer' },
      outside: { type: 'boolean' },
      dishes: { type: 'array', items: { type: 'string' } }
    },
    required: ['restaurant', 'guests', 'outside', 'dishes']
  }
}

const complete = (as: string, params: Record<string, unknown>): Step => ({
  call: {
    method: 'completion',
    collect: 'text',
    params: {
      modelId: '$model',
      stream: true,
      captureThinking: true,
      generationParams: GENERATION,
      ...params
    },
    as
  }
})

const project = (from: string, path: string, as: string): Step => ({
  project: { from: `$${from}`, path, as }
})

const check = (on: string, named: string, args: Record<string, unknown> = {}): Step => ({
  assert: { on: `$${on}`, named, with: args }
})

const checkExpectation = (on: string): Step => ({
  assert: { on: `$${on}`, use: 'expectation' }
})

/** The run's reasoning was captured, and holds no markup. */
const checkThinking = (run: string): Step[] => [
  project(run, 'thinkingText', `${run}Thinking`),
  check(`${run}Thinking`, 'nonEmptyText'),
  checkExpectation(`${run}Thinking`)
]

const glimmerTest = (
  name: string,
  expectation: TestDefinition['expectation'],
  steps: Step[],
  rest: Partial<TestDefinition> = {}
): TestDefinition => ({
  testId: `glimmer-${name}`,
  params: {},
  expectation,
  metadata: { category: 'glimmer', dependency: DEPENDENCY, estimatedDurationMs: 120000 },
  steps: [{ useModel: { deps: [DEPENDENCY], as: 'model' } }, ...steps],
  ...rest
})

/** The thinking and the answer arrive apart, both without markup. */
const reasoningEffortTest = (reasoningEffort: string) =>
  glimmerTest(`reasoning-${reasoningEffort}`, withoutMarkup(), [
    complete('run', {
      history: [user('What is 17 times 23? Reply with the number.')],
      generationParams: { ...GENERATION, reasoningEffort }
    }),
    project('run', 'text', 'answer'),
    check('answer', 'containsAll', { terms: ['391'] }),
    checkExpectation('answer'),
    ...checkThinking('run')
  ])

/** The limit falls inside the first reasoning message, so there is no answer yet. */
const cutOffWhileReasoning = glimmerTest('cut-off-while-reasoning', withoutMarkup(), [
  complete('run', {
    history: [user('Explain step by step why 391 is not a prime number.')],
    generationParams: { ...GENERATION, reasoningEffort: 'high', predict: 16 }
  }),
  project('run', 'text', 'answer'),
  check('answer', 'isEmptyText'),
  project('run', 'stopReason', 'stopReason'),
  check('stopReason', 'valueIn', { values: ['length'] }),
  ...checkThinking('run')
])

const toolCall = glimmerTest('tool-call', withoutMarkup(), [
  complete('run', {
    history: [user("What's the weather in Paris right now?")],
    tools: [WEATHER_TOOL]
  }),
  project('run', 'toolCalls', 'calls'),
  check('calls', 'lengthIs', { length: 1 }),
  project('calls', '[0].name', 'name'),
  check('name', 'valueIn', { values: ['get_weather'] }),
  project('calls', '[0].arguments.city', 'city'),
  check('city', 'valueIn', { values: ['Paris'] }),
  project('run', 'text', 'text'),
  checkExpectation('text'),
  ...checkThinking('run')
])

const parallelToolCalls = glimmerTest('parallel-tool-calls', withoutMarkup(), [
  complete('run', {
    history: [user("What's the weather in Tokyo and in Paris? Check both at the same time.")],
    tools: [WEATHER_TOOL]
  }),
  project('run', 'toolCalls', 'calls'),
  check('calls', 'lengthIs', { length: 2 }),
  project('calls', '[*].arguments.city', 'cities'),
  check('cities', 'containsAll', { terms: ['Tokyo', 'Paris'] }),
  project('run', 'text', 'text'),
  checkExpectation('text'),
  ...checkThinking('run')
])

/** Glimmer writes every argument as text; the tool's schema gives each its type. */
const typedToolArguments = glimmerTest('typed-tool-arguments', withoutMarkup(), [
  complete('run', {
    history: [
      user('Book a table at Noa for 4 guests, outside. Pre-order these dishes: soup, fish.')
    ],
    tools: [BOOKING_TOOL]
  }),
  project('run', 'toolCalls', 'calls'),
  check('calls', 'lengthIs', { length: 1 }),
  project('calls', '[0].arguments.restaurant', 'restaurant'),
  check('restaurant', 'valueIn', { values: ['Noa'] }),
  project('calls', '[0].arguments.guests', 'guests'),
  check('guests', 'valueIn', { values: [4] }),
  project('calls', '[0].arguments.outside', 'outside'),
  check('outside', 'isTrue'),
  project('calls', '[0].arguments.dishes', 'dishes'),
  check('dishes', 'lengthIs', { length: 2 }),
  check('dishes', 'containsAll', { terms: ['soup', 'fish'] }),
  project('run', 'text', 'text'),
  checkExpectation('text'),
  ...checkThinking('run')
])

/** The model would answer this without a tool. */
const requiredToolChoice = glimmerTest('tool-choice-required', withoutMarkup(), [
  complete('run', {
    history: [user('Hello! I am in Paris.')],
    tools: [WEATHER_TOOL],
    generationParams: { ...GENERATION, toolChoice: 'required' }
  }),
  project('run', 'toolCalls', 'calls'),
  check('calls', 'toolCallShape', {
    name: 'get_weather',
    argKeys: ['city'],
    declared: ['get_weather']
  }),
  project('run', 'text', 'text'),
  checkExpectation('text'),
  ...checkThinking('run')
])

const WEATHER_QUESTION = user("What's the weather in Paris right now?")

const answerAfterToolResult = glimmerTest('answer-after-tool-result', withoutMarkup('31'), [
  complete('first', { history: [WEATHER_QUESTION], tools: [WEATHER_TOOL] }),
  project('first', 'toolCalls', 'calls'),
  check('calls', 'lengthIs', { length: 1 }),
  project('calls', '[0].id', 'callId'),
  complete('second', {
    history: [
      WEATHER_QUESTION,
      { role: 'assistant', content: '', toolCalls: '$calls' },
      { role: 'tool', toolCallId: '$callId', content: '{"temperatureC":31,"sky":"clear"}' }
    ],
    tools: [WEATHER_TOOL]
  }),
  project('second', 'text', 'answer'),
  checkExpectation('answer'),
  ...checkThinking('second')
])

/** The second turn sends the first answer back and reuses the cache saved from its raw output. */
const CACHE_KEY = 'glimmer-second-turn'
const FIRST_QUESTION = user('My cat is called Biscuit. Reply with one short sentence.')
const cachedSecondTurn = glimmerTest(
  'cached-second-turn',
  withoutMarkup('Biscuit'),
  [
    complete('first', { history: [FIRST_QUESTION], kvCache: CACHE_KEY }),
    project('first', 'text', 'firstAnswer'),
    check('firstAnswer', 'nonEmptyText'),
    complete('second', {
      history: [
        FIRST_QUESTION,
        { role: 'assistant', content: '$firstAnswer' },
        user('What is my cat called?')
      ],
      kvCache: CACHE_KEY
    }),
    // `promptTokens` counts what the turn had to evaluate. The second prompt holds the first, so
    // it is only the smaller number when the cache was reused.
    project('first', 'stats.promptTokens', 'firstEvaluated'),
    project('second', 'stats.promptTokens', 'secondEvaluated'),
    { compare: { left: '$firstEvaluated', right: '$secondEvaluated', named: 'greaterThan' } },
    project('second', 'text', 'answer'),
    checkExpectation('answer'),
    ...checkThinking('second')
  ],
  { finally: [{ call: { method: 'deleteCache', params: { kvCacheKey: CACHE_KEY } } }] }
)

const jsonSchema = glimmerTest('json-schema', withoutMarkup('Tallinn'), [
  complete('run', {
    history: [user('What is the capital of Estonia, and how many letters does its name have?')],
    responseFormat: {
      type: 'json_schema',
      jsonSchema: {
        name: 'capital',
        schema: {
          type: 'object',
          properties: { capital: { type: 'string' }, letters: { type: 'integer' } },
          required: ['capital', 'letters'],
          additionalProperties: false
        }
      }
    }
  }),
  project('run', 'text', 'answer'),
  check('answer', 'jsonObjectShape', {
    fields: { capital: 'string', letters: 'integer' },
    exactKeys: ['capital', 'letters']
  }),
  checkExpectation('answer')
])

const imageInput = glimmerTest('image-input', withoutMarkup(), [
  { asset: { kind: 'image', file: 'elephant.jpg', form: 'path', as: 'image' } },
  complete('run', {
    history: [
      {
        role: 'user',
        content: [
          { type: 'media', path: '$image' },
          { type: 'text', text: 'What animal is in this image? Reply with one word.' }
        ]
      }
    ]
  }),
  project('run', 'text', 'answer'),
  check('answer', 'containsAll', { terms: ['elephant'] }),
  checkExpectation('answer')
])

export const glimmerTests: TestDefinition[] = [
  ...['low', 'medium', 'high', 'xhigh'].map(reasoningEffortTest),
  cutOffWhileReasoning,
  toolCall,
  parallelToolCalls,
  typedToolArguments,
  requiredToolChoice,
  answerAfterToolResult,
  cachedSecondTurn,
  jsonSchema,
  imageInput
]
