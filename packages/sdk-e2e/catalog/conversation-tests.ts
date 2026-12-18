// Conversation mode: `startConversation` runs microphone → transcription → LLM → speech → speakers
// in Fabric's conversation engine. The runners have no microphone to rely on, and on macOS a
// process without a microphone usage description is ended when it opens one, so no test here opens
// an audio device. A session goes as far as it can without one: a microphone index past the listed
// devices lets the engine load and warm up all three models, then fail where it would open the
// microphone, and the stop tests end a session before that.
// Imperative: the bodies act on events as they arrive and race a stop against the session
// opening, which the step vocabulary cannot say.
import type { TestDefinition } from '@qvac/test-suite'

export const conversationDevices: TestDefinition = {
  testId: 'conversation-devices',
  params: {},
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'conversation',
    dependency: 'conversation',
    estimatedDurationMs: 30000
  }
}

// The whole engine start: the three models load and warm up natively, and the session then fails
// on a microphone index no device has, with its final events and a `ConversationFailedError`.
export const conversationEngineStart: TestDefinition = {
  testId: 'conversation-engine-start',
  params: { expectedFailure: 'Audio device index is out of range' },
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'conversation',
    dependency: 'conversation',
    estimatedDurationMs: 120000
  }
}

// A stop after the session opened ends it cleanly, the model then runs another conversation, and
// unloading it afterwards succeeds.
export const conversationStop: TestDefinition = {
  testId: 'conversation-stop',
  params: {},
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'conversation',
    dependency: 'conversation',
    estimatedDurationMs: 60000
  }
}

// A stop sent before the session opened cancels the request, and the model then runs another
// conversation: nothing of the first one holds the process's conversation slot.
export const conversationStopBeforeOpen: TestDefinition = {
  testId: 'conversation-stop-before-open',
  params: {},
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'conversation',
    dependency: 'conversation',
    estimatedDurationMs: 60000
  }
}

// `loadModel` refuses a setting the engine would refuse, and the error names the setting.
export const conversationInvalidSetting: TestDefinition = {
  testId: 'conversation-invalid-setting',
  params: { setting: 'llmMaxTokens', llmMaxTokens: 4096, llmContextTokens: 4096 },
  expectation: { validation: 'function', fn: () => true },
  suites: ['imperative'],
  metadata: {
    category: 'conversation',
    dependency: 'conversation',
    estimatedDurationMs: 10000
  }
}

export const conversationTests = [
  conversationDevices,
  conversationEngineStart,
  conversationStop,
  conversationStopBeforeOpen,
  conversationInvalidSetting
] as const
