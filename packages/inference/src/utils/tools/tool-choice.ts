import type { Tool } from '@/schemas/index'

const TOOL_CHOICE_MODES: ReadonlySet<string> = new Set(['auto', 'none', 'required'])

// The tool a `toolChoice` names; undefined for a mode or no choice.
export function namedToolChoice(toolChoice: string | undefined): string | undefined {
  return toolChoice === undefined || TOOL_CHOICE_MODES.has(toolChoice) ? undefined : toolChoice
}

// The tools a reply may call. The addon's grammar makes the model call the named
// tool, but says nothing about call markup in that call's strings, so a call to
// any other tool is rejected when the reply is parsed too.
export function callableTools(tools: Tool[], toolChoice: string | undefined): Tool[] {
  const named = namedToolChoice(toolChoice)
  return named === undefined ? tools : tools.filter((tool) => tool.name === named)
}
