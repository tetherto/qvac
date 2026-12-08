import type { ToolCall, ToolCallError } from '@/schemas/index'

export type HeldToolCalls = ReturnType<typeof createHeldToolCalls>

/**
 * Closed tool-call frames whose fate depends on the text after them. More
 * frames, whitespace and markup keep the group held; prose makes the whole
 * group examples, shown as text; the end of the turn, or a later frame that
 * fails to parse, makes them calls. A frame's failed calls are held with its
 * parsed ones. The owner decides which, then `take`s the group.
 */
export function createHeldToolCalls() {
  let raw = ''
  let calls: ToolCall[] = []
  // A failed call beside parsed ones, reported after the first `after` calls.
  let errors: { after: number; error: ToolCallError }[] = []

  return {
    get active() {
      return calls.length > 0
    },
    get size() {
      return calls.length
    },
    // A closed frame joins the group: its text, its calls and its failed calls.
    hold(
      text: string,
      frameCalls: readonly ToolCall[],
      frameErrors: readonly ToolCallError[] = []
    ) {
      raw += text
      calls.push(...frameCalls)
      for (const error of frameErrors) errors.push({ after: calls.length, error })
    },
    // Text between frames, shown with them if they turn out to be examples.
    pad(text: string) {
      if (calls.length > 0) raw += text
    },
    take() {
      const held = { raw, calls, errors }
      raw = ''
      calls = []
      errors = []
      return held
    }
  }
}
