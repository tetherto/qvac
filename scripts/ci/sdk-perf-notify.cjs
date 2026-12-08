// A failed scheduled sdk-perf.yml run comments on its open tracking issue, or opens one, with every summary.md under
// SUMMARIES minus the changed-package list.
const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

const TITLE = 'SDK perf check failing on main'
const LABEL = 'github_actions'

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo
  const dir = process.env.SUMMARIES
  const summaries = existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .filter((f) => basename(f) === 'summary.md')
        .map((f) => (dirname(f) === '.' ? '' : `## ${dirname(f)}\n\n`) + readFileSync(join(dir, f), 'utf8').replace(/<details>[\s\S]*?<\/details>\n?/g, ''))
    : []
  const body = [
    `Run: ${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`,
    '',
    'Triage and accepting a regression: packages/sdk-e2e/perf/README.md.',
    '',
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
