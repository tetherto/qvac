// Turns "artefacts staged, tests skipped" into an error, so a parity suite cannot pass as a no-op behind a green check.
//
// Each suite entry: `name` for messages, `models` mapping test env vars to manifest models, `stagedBy` the env var
// that turns the guard on, and at least one of `skipped` (any log line matching it is an error) and `required` (some
// log line must match it; `missing` says what its absence means).

export function stagedErrors(lines, env, suites) {
  const errors = []
  for (const s of suites) {
    if (!env[s.stagedBy]) continue
    const skipped = s.skipped ? lines.filter((l) => s.skipped.test(l)) : []
    if (skipped.length) {
      errors.push(`${s.name} artefacts are staged but tests were skipped:\n${skipped.join('\n')}`)
    }
    if (s.required && !lines.some((l) => s.required.test(l))) {
      errors.push(`${s.stagedBy} is set but ${s.missing ?? `no log line matched ${s.required}`}`)
    }
  }
  return errors
}

export const suiteModels = (suites) => Object.assign({}, ...suites.map((s) => s.models))
