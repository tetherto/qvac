import type { Expectation, TestDefinition } from '@qvac/test-suite'
import type { DecisionBatchRequest, DecisionResult, DecisionSingleRequest } from './wire-types.js'

export type DecisionSingleParams = DecisionSingleRequest
export type DecisionBatchParams = DecisionBatchRequest
export type DecisionInvalidRequestParams = {
  invalid: DecisionSingleParams
  recovery: DecisionSingleParams
}

type DecisionTestDefinition = Omit<TestDefinition, 'params'> &
  (
    | { testId: 'decision-ticket' | 'decision-ticket-laya'; params: DecisionSingleParams }
    | {
        testId:
          | 'decision-concurrent-queued'
          | 'decision-structured-batch'
          | 'decision-structured-batch-parity'
        params: DecisionBatchParams
      }
    | {
        testId: 'decision-invalid-request' | 'decision-image-too-large'
        params: DecisionInvalidRequestParams
      }
    | { testId: 'decision-image'; params: DecisionSingleParams }
    | { testId: 'decision-image-batch'; params: DecisionBatchParams }
  )

const questions: DecisionSingleParams['questions'] = {
  department: {
    type: 'choice',
    instructions: 'Which team should handle this ticket?',
    criteria: { billing: 'Payments and refunds', technical: 'Bugs and outages' }
  },
  urgency: {
    type: 'score',
    instructions: 'How urgent is this?',
    criteria: ['not urgent', 'somewhat urgent', 'very urgent']
  },
  refund: { type: 'noul', instructions: 'Does the customer ask for a refund?' }
}
const state = 'My payment failed twice and I was charged both times. Please refund the duplicate.'
const structuredBatch: DecisionBatchParams = {
  states: [
    { message: 'The app crashes on startup.' },
    [{ role: 'user', content: "Please send me last month's invoice." }]
  ],
  questions
}

export type DecisionComparison = { results: DecisionResult[]; reference: DecisionResult[] }

// Check SDK behavior on the same device without assuming a particular classification.
const tolerance = 1e-3
const isProbability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1
const close = (left: number, right: number) => Math.abs(left - right) <= tolerance

function validDistribution(probabilities: Record<string, number>, keys: string[]): boolean {
  return (
    Object.keys(probabilities).length === keys.length &&
    keys.every((key) => isProbability(probabilities[key])) &&
    close(
      Object.values(probabilities).reduce((sum, value) => sum + value, 0),
      1
    )
  )
}

function validDecision(result: DecisionResult): boolean {
  const { department, urgency, refund } = result.answers
  return (
    Object.keys(result.answers).sort().join(',') === 'department,refund,urgency' &&
    department?.type === 'choice' &&
    ['billing', 'technical'].includes(String(department.choice)) &&
    validDistribution(department.probabilities, ['billing', 'technical']) &&
    close(
      department.probabilities[String(department.choice)],
      Math.max(...Object.values(department.probabilities))
    ) &&
    urgency?.type === 'score' &&
    validDistribution(urgency.probabilities, ['0', '1', '2']) &&
    Object.keys(urgency.legend).sort().join(',') === '0,1,2' &&
    urgency.score >= 0 &&
    urgency.score <= 2 &&
    close(urgency.score, urgency.probabilities['1'] + 2 * urgency.probabilities['2']) &&
    refund?.type === 'noul' &&
    isProbability(refund.noul) &&
    isProbability(department.confidence) &&
    isProbability(urgency.confidence) &&
    result.usage.inputTokens > 0
  )
}

function decisionExpectation(count: number, compareNumbers = true): Expectation {
  return {
    validation: 'function',
    fn: (value: unknown) => {
      const { results, reference } = value as DecisionComparison
      const passed =
        results.length === count &&
        reference.length === count &&
        [...results, ...reference].every(validDecision) &&
        results.every((result, index) => {
          const expected = reference[index]
          return (
            result.model === expected.model &&
            result.usage.inputTokens === expected.usage.inputTokens &&
            result.usage.outputTokens === expected.usage.outputTokens &&
            Object.entries(result.answers).every(([id, answer]) => {
              const other = expected.answers[id]
              if (answer.type !== other.type) return false
              if (
                !compareNumbers &&
                answer.type === 'choice' &&
                other.type === 'choice' &&
                answer.choice !== other.choice
              ) {
                return false
              }
              if (
                answer.type === 'score' &&
                other.type === 'score' &&
                JSON.stringify(answer.legend) !== JSON.stringify(other.legend)
              ) {
                return false
              }
              // Packed forward passes can round differently from individual calls.
              if (!compareNumbers) return true
              if (answer.type === 'noul') {
                return other.type === 'noul' && close(answer.noul, other.noul)
              }
              if (other.type === 'noul') return false
              return (
                Object.keys(answer.probabilities).every((key) =>
                  close(answer.probabilities[key], other.probabilities[key])
                ) &&
                (answer.type !== 'score' ||
                  (other.type === 'score' && close(answer.score, other.score)))
              )
            })
          )
        })
      return { passed, output: JSON.stringify({ results, reference }) }
    }
  }
}

// A 32x32 RGB PNG, the addon's own image fixture.
const image =
  'data:image/png;base64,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'
// A PNG that holds only a header declaring 10000x10000 pixels, over the default 50 MP limit.
const hugeImage =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAJxAAACcQCAIAAAA1LPVwAAAAAElFTkSuQmCC'
const imageQuestions: DecisionSingleParams['questions'] = {
  colorful: { type: 'noul', instructions: 'Is the image colorful?' }
}
const imageState = 'What does the picture show?'

export type DecisionImageComparison = {
  images: boolean | undefined
  results: DecisionResult[]
  textOnly: DecisionResult[]
}

// The answers carry no known value for a 32x32 fixture. What the test can prove is that the
// projector is loaded and that the image reaches the model: the same state costs more input
// tokens with it than without it.
function imageExpectation(count: number): Expectation {
  return {
    validation: 'function',
    fn: (value: unknown) => {
      const { images, results, textOnly } = value as DecisionImageComparison
      const passed =
        images === true &&
        results.length === count &&
        textOnly.length === count &&
        results.every((result, index) => {
          const { colorful } = result.answers
          return (
            Object.keys(result.answers).join(',') === 'colorful' &&
            colorful?.type === 'noul' &&
            isProbability(colorful.noul) &&
            result.usage.inputTokens > textOnly[index].usage.inputTokens
          )
        })
      return { passed, output: JSON.stringify(value) }
    }
  }
}

export const decisionTests = [
  {
    testId: 'decision-concurrent-queued',
    params: {
      states: [state, 'The app crashes on startup.'],
      questions
    },
    expectation: decisionExpectation(2),
    metadata: { category: 'decision', dependency: 'decision', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-ticket',
    params: { state, questions },
    suites: ['smoke'],
    expectation: decisionExpectation(1),
    metadata: { category: 'decision', dependency: 'decision', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-ticket-laya',
    params: { state, questions },
    expectation: decisionExpectation(1),
    metadata: { category: 'decision', dependency: 'decision-laya', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-structured-batch',
    params: structuredBatch,
    expectation: decisionExpectation(2, false),
    metadata: { category: 'decision', dependency: 'decision', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-structured-batch-parity',
    params: structuredBatch,
    expectation: decisionExpectation(2),
    metadata: { category: 'decision', dependency: 'decision-parity', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-invalid-request',
    params: {
      // More score levels than any model takes: upstream rejects the request.
      invalid: {
        state,
        questions: {
          ...questions,
          urgency: {
            type: 'score',
            instructions: 'How urgent is this?',
            criteria: Array.from({ length: 11 }, (_, level) => `level ${level}`)
          }
        }
      },
      recovery: { state, questions }
    },
    expectation: decisionExpectation(1),
    metadata: { category: 'decision', dependency: 'decision', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-image',
    params: { state: imageState, files: [image], questions: imageQuestions },
    expectation: imageExpectation(1),
    metadata: { category: 'decision', dependency: 'decision-image', estimatedDurationMs: 60000 }
  },
  {
    // `files` go with every state of a batch.
    testId: 'decision-image-batch',
    params: {
      states: [imageState, { caption: 'A photo from the trip' }],
      files: [image],
      questions: imageQuestions
    },
    expectation: imageExpectation(2),
    metadata: { category: 'decision', dependency: 'decision-image', estimatedDurationMs: 60000 }
  },
  {
    testId: 'decision-image-too-large',
    params: {
      // Rejected from the PNG header, before decoding.
      invalid: { state: imageState, files: [hugeImage], questions: imageQuestions },
      recovery: { state: imageState, files: [image], questions: imageQuestions }
    },
    expectation: imageExpectation(1),
    metadata: { category: 'decision', dependency: 'decision-image', estimatedDurationMs: 60000 }
  }
] satisfies DecisionTestDefinition[]
