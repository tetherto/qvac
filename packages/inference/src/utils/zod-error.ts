import { z } from 'zod'

type Issue = z.core.$ZodIssue

export function formatZodError(error: z.ZodError): string {
  return z.prettifyError(error)
}

export function narrowToRequestType(error: z.ZodError): z.ZodError {
  const issues = issuesOfOwnType(error.issues)
  return issues === undefined || issues === error.issues ? error : new z.ZodError(issues)
}

function issuesOfOwnType(issues: Issue[]): Issue[] | undefined {
  if (issues.some((issue) => issue.path[0] === 'type')) return undefined
  const [only] = issues
  if (issues.length !== 1 || only?.code !== 'invalid_union') return issues
  const options = only.errors
    .map(issuesOfOwnType)
    .filter((option): option is Issue[] => option !== undefined)
  if (options.length === 0) return undefined
  return options.length === 1 ? options[0] : issues
}
