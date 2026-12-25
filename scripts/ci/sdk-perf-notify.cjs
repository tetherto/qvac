// A failed scheduled sdk-perf.yml run comments on its open tracking issue, or opens one, with every summary.md under
// SUMMARIES minus the changed-package list.
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

const TITLE = 'SDK perf check failing on main'
const LABEL = 'github_actions'

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo
  const dir = process.env.SUMMARIES
  const files = existsSync(dir)
    ? readdirSync(dir, { recursive: true }).filter((f) => basename(f) === 'summary.md')
    : []
  // Scheduled runs expect both checks on each desktop pool, even when setup fails before a report is written.
  const missing = JSON.parse(process.env.DESKTOP_PLATFORMS || '[]')
    .flatMap((os) => [`sdk-perf-aa-${os}`, `sdk-perf-ab-${os}`])
    .filter((name) => !files.includes(join(name, 'summary.md')))
  const summaries = files.map((f) =>
    (dirname(f) === '.' ? '' : `## ${dirname(f)}\n\n`) + readFileSync(join(dir, f), 'utf8').replace(/<details>[\s\S]*?<\/details>\n?/g, '')
  )
  const body = [
    `Run: ${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`,
    '',
    'Triage and accepting a regression: packages/sdk-e2e/perf/README.md.',
    '',
    ...(summaries.length && missing.length ? [`No summary for ${missing.join(', ')}.`, ''] : []),
    ...(summaries.length ? summaries : ['No summary: the run failed before the report.'])
  ].join('\n')
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    labels: LABEL,
    per_page: 100
  })
  const existing = issues.find((i) => i.pull_request === undefined && i.title === TITLE)
  if (existing) {
    await github.rest.issues.createComment({ owner, repo, issue_number: existing.number, body })
    core.info(`commented on #${existing.number}`)
  } else {
    const { data } = await github.rest.issues.create({
      owner,
      repo,
      title: TITLE,
      body,
      labels: [LABEL]
    })
    core.info(`opened #${data.number}`)
  }
}
