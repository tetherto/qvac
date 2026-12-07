# GitHub and CI guidance

Use the active workflows, actions, and validation scripts as the source of truth.
Do not duplicate current matrices, runner labels, workflow counts, action versions,
or required-check configuration in agent instructions.

Read the relevant references before changing CI:

- [`../docs/ci/LABELS.md`](../docs/ci/LABELS.md) for labels and fork trust.
- [`../docs/ci/MERGE-GUARD.md`](../docs/ci/MERGE-GUARD.md) for required-check wiring.
- [`../docs/ci/SELF-HOSTED-RUNNERS.md`](../docs/ci/SELF-HOSTED-RUNNERS.md) for
  persistent runners and workspace cleanup.
- [`../docs/ci/TEAMS.md`](../docs/ci/TEAMS.md) for approval ownership.
- [`../docs/ci/MOBILE-ON-DEMAND.md`](../docs/ci/MOBILE-ON-DEMAND.md) for dispatching
  addon mobile (Device Farm) tests and choosing the prebuild source.
- [`../docs/agent-automation.md`](../docs/agent-automation.md) for automation safety.
- [`../docs/ci/workflow-standard.md`](../docs/ci/workflow-standard.md) for packages on
  the CI contract.

Before changing a package's CI, check whether its `project.json` carries the
`ci:addons` or `ci:sdk` tag (`pnpm exec nx show projects --projects tag:ci:addons,tag:ci:sdk`):

- Tagged: change the package's own `project.json`, `ci/` directory or model manifest.
  Change a shared workflow or action only when most packages on the contract need it,
  and never add a package-specific condition to one. Use the `qv-ci-contract` skill.
- Untagged: keep to the workflows the package names itself, such as the registry
  server's `publish-registry-server.yml`.

When editing workflows or composite actions:

- Pin third-party actions to full commit SHAs and retain a readable version comment.
- Use the `tetherto/qvac-actions` wrapper for an upstream action whenever one exists
  (see its [README](https://github.com/tetherto/qvac-actions#readme)), pinned to the
  same release as the repository's other `qvac-actions` references. Call the upstream
  action directly only when no wrapper exists; if the wrapper lacks an input the step
  needs, add the input to the wrapper first.
- Declare the least permissions needed. Prefer OIDC to long-lived credentials.
- Treat fork-controlled code and metadata as untrusted, and never expose secrets to
  untrusted pull-request execution.
- Never trigger a workflow on `pull_request_target` or ask for a policy that re-allows
  it. Start privileged pull-request work from `workflow_run` on a `pull_request`
  workflow that holds no secrets; `ci-trust-policy.test.mjs` fails on the trigger.
- Quote shell inputs and pass untrusted values through environment variables rather
  than interpolating them into scripts.
- Make a job that publishes, tags or releases succeed when re-run after it
  already succeeded. Skip what exists only when it records this run's source
  (npm `gitHead`, a tag's commit), and fail when it records another. If the
  thing records no source, say in the workflow why skipping or overwriting it
  is safe.
- Preserve the repository's merge-guard architecture when adding a gating job.
- Follow the documented cleanup pattern for persistent self-hosted runners.
- Run the narrowest relevant workflow linter and script tests before handoff.

Rewrite CI documentation in place when behavior changes. Do not append corrective
notes that leave obsolete instructions active.
