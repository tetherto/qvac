---
name: qv-skill-list
description: Catalog of all repo qv-* custom skills with one-line purpose and when-to-use. Use when the user asks what skills exist, which skill to use, how to invoke a skill, or invokes /qv-skill-list.
---

# QVAC Custom Skills Catalog

All custom repo skills live under `.agents/skills/` and use the `qv-` prefix. Invoke with `/qv-<name>` in chat.

**Not listed here (by design):**

- [`setup`](../setup/SKILL.md) — repo-wide bootstrap (`/setup`); copies shared config from `packages/ocr-ggml/.agent/` into `.claude/` and `.cursor/`.
- `packages/ocr-ggml/.agent/skills/` — framework skills (`orchestrate`, `release`, `ci-validate`, `commit-trace`, `review`); installed by `/setup`, not `qv-*` prefixed.

## How to invoke

| Mode | Behavior |
|------|----------|
| **Auto-invokable** | No `disable-model-invocation` in frontmatter — the agent may load the skill when your request matches the description. |
| **Manual only** | `disable-model-invocation: true` or `agents/openai.yaml` with `allow_implicit_invocation: false` — invoke explicitly with `/qv-<name>` (or ask the agent to run that skill). |

When unsure which skill fits, scan the tables below or ask: *"which qv skill should I use for …?"*

---

## PR workflow (cross-pod)

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-pr-review`](../qv-pr-review/SKILL.md) | Deep PR review: gitflow, CI, format, code quality, security; posts a PENDING GitHub review with inline comments. | Reviewing any PR, given a PR URL, or follow-up from a pod status/my skill. **Manual:** `/qv-pr-review` |
| [`qv-pr-test`](../qv-pr-test/SKILL.md) | Plan and run local PR validation; discovers packages/scripts, recommends test tier, analyzes results. | Testing a PR locally before merge. **Manual:** `/qv-pr-test` |
| [`qv-pr-mine`](../qv-pr-mine/SKILL.md) | Your open PRs across all pods, merge readiness, Slack ping messages for reviewers. | "What are my PRs?", merge readiness, who to ping. **Manual:** `/qv-pr-mine` |

---

## DevOps pod

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-devops-pr-create`](../qv-devops-pr-create/SKILL.md) | PR titles and bodies for CI/CD, composite actions, automation, IaC. | Creating a DevOps PR. **Manual:** `/qv-devops-pr-create` |
| [`qv-devops-pr-review`](../qv-devops-pr-review/SKILL.md) | `/qv-pr-review` plus GitHub Actions security audit (pinning, permissions, OIDC, secrets). | Reviewing PRs that touch DevOps paths. **Manual:** `/qv-devops-pr-review` |
| [`qv-devops-pr-status`](../qv-devops-pr-status/SKILL.md) | Team DevOps PR dashboard: re-review, stale, needs-review, conflicts. | DevOps pod PR queue health. **Manual:** `/qv-devops-pr-status` |
| [`qv-devops-why-my-pr-not`](../qv-devops-why-my-pr-not/SKILL.md) | Diagnose missing CI checks or merge blockers (labels, CODEOWNERS, approvals). | "Why aren't checks running?" / "Why can't I merge?" **Manual:** `/qv-devops-why-my-pr-not` |
| [`qv-devops-daily-update`](../qv-devops-daily-update/SKILL.md) | Slack standup (Done / Planned / Blockers) from PRs, reviews, CI. | DevOps EOD or standup. **Manual:** `/qv-devops-daily-update` |
| [`qv-mobile-test-dispatch`](../qv-mobile-test-dispatch/SKILL.md) | Start an addon mobile (Device Farm) test and pick the right prebuild source; where the Android/iOS and C++ logs are. | "Run mobile tests for X" / "test my native change on a device" / reading a mobile failure. **Manual:** `/qv-mobile-test-dispatch` |
| [`qv-ci-contract`](../qv-ci-contract/SKILL.md) | Change CI for a package on the CI contract (`ci:addons` or `ci:sdk` tag), add a package to it, or write an action the contract's groups call. | A tagged package's build/test/publish CI, the contract workflows, a native provider such as fabric, or adding a package to the contract. |

---

## SDK pod

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-sdk-pr-create`](../qv-sdk-pr-create/SKILL.md) | PR descriptions for SDK pod packages (`sdk`, `sdk-tools`, `rag`, `logging`, `error`). | Creating an SDK pod PR; may chain to backmerge. **Auto** |
| [`qv-sdk-pr-status`](../qv-sdk-pr-status/SKILL.md) | Team SDK pod PR dashboard. | SDK pod PR queue. **Manual:** `/qv-sdk-pr-status` |
| [`qv-sdk-changelog`](../qv-sdk-changelog/SKILL.md) | Changelogs for SDK pod packages (tag-based GitFlow). | Release prep, `CHANGELOG_LLM.md`. **Auto** |
| [`qv-sdk-backmerge`](../qv-sdk-backmerge/SKILL.md) | Open backmerge PR (release version bump + changelog → `main`). | After SDK release PR; often chained from `qv-sdk-pr-create`. **Auto** |
| [`qv-release-train`](../qv-release-train/SKILL.md) | Release a train's packages (`.github/release-trains.json`) from one branch and one publish run. | Packages of a train moving together. **Auto** |
| [`qv-sdk-e2e-create`](../qv-sdk-e2e-create/SKILL.md) | Scaffold e2e tests in `packages/sdk-e2e` for new/changed public APIs. | Adding consumer-facing SDK APIs. **Auto** |
| [`qv-sdk-update-models`](../qv-sdk-update-models/SKILL.md) | Regen the inference `models.ts` from live registry and open a `[mod]` PR; optional provider cascade. | After registry model updates; `/qv-sdk-update-models`. **Manual** |
| [`qv-agent-stack-sync`](../qv-agent-stack-sync/SKILL.md) | Plan / draft-cascade / promote the SDK → CLI → AI SDK provider → OpenCode + OpenClaw release chain. | Agent-stack release prep; `/qv-agent-stack-sync --plan`. **Auto** |

---

## Addon pod (native inference / decoder / OCR)

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-addon-changelog`](../qv-addon-changelog/SKILL.md) | Changelog entries for a target add-on package. | Add-on release prep. **Auto** |
| [`qv-addon-pr-create`](../qv-addon-pr-create/SKILL.md) | PR descriptions for non-SDK inference addons, decoder, OCR. | "Prepare PR description" for an addon. **Auto** |
| [`qv-addon-release-notes`](../qv-addon-release-notes/SKILL.md) | Release notes for addon packages. | Addon release notes. **Auto** |

---

## Fabric rollout

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-fabric-rollout`](../qv-fabric-rollout/SKILL.md) | Index of a qvac-fabric rollout: validate, tag and publish, release the consumers; shared rules for CI runs and the npm gate. | Landing a new qvac-fabric version or a `@qvac/fabric` rebuild; start here. **Manual:** `/qv-fabric-rollout` |
| [`qv-fabric-1-validate`](../qv-fabric-1-validate/SKILL.md) | Overlay an untagged fabric ref (or a registry PR's port) on `packages/fabric`, run every consumer's desktop and mobile CI on that prebuild, check package sizes and chat formats. Offers to start from the commit the Fabric Nightly already tested. | Before a fabric version is tagged. **Manual:** `/qv-fabric-1-validate` |
| [`qv-fabric-2-publish`](../qv-fabric-2-publish/SKILL.md) | Tag the validated commit, open the registry PR and the `@qvac/fabric` bump PR, watch the release to the npm gate, close the validation PR. | After Phase 1 is green, or for a `@qvac/fabric` patch. **Manual:** `/qv-fabric-2-publish` |
| [`qv-fabric-3-release`](../qv-fabric-3-release/SKILL.md) | One PR moving every consumer's `@qvac/fabric` range, then watch the consumer releases to the npm gate. | After a new `@qvac/fabric` minor is public. **Manual:** `/qv-fabric-3-release` |

---

## Registry server

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-registry-autobase-patterns`](../qv-registry-autobase-patterns/SKILL.md) | Autobase, HyperDB, multi-writer patterns, replication debugging. | Registry server, Autobase/HyperDB schemas, Corestore issues. **Auto** |

---

## Documentation website

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-docs-solution-create`](../qv-docs-solution-create/SKILL.md) | Solutions pages: generalize a supported use case into a docs page and register it in the site navigation. | A real developer, company, or partner scenario should become reusable documentation. **Manual:** `/qv-docs-solution-create` |

---

## Developer diary and standup

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-dev-diary-setup`](../qv-dev-diary-setup/SKILL.md) | Opt-in local dev diary (`~/.config/qvac-pr-skills/`). | Enable diary, `diary --init`, configure capture. **Manual:** `/qv-dev-diary-setup` |
| [`qv-dev-diary`](../qv-dev-diary/SKILL.md) | Read, inspect, append diary entries. | View today's log, add notes after setup. **Manual:** `/qv-dev-diary` |
| [`qv-daily-work-update`](../qv-daily-work-update/SKILL.md) | Personal EOD update from diary + GitHub + PR state. | Personal standup / "what did I do today". **Manual:** `/qv-daily-work-update` |

---

## Code quality

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-quality-reporting`](../qv-quality-reporting/SKILL.md) | Run deterministic quality analysis, triage cohesive debt groups, and prepare proposals. | Initial debt triage, recurring quality review, or twice-monthly reporting setup. **Manual:** `/qv-quality-reporting` |

---

## Ecosystem and compliance

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-holepunch-dev`](../qv-holepunch-dev/SKILL.md) | Holepunch/P2P/Bare/Pear API discovery via docs.pears.com and `gh`. | Hypercore, Hyperswarm, Autobase, Bare, Pear development. **Auto** |
| [`qv-notice-generate`](../qv-notice-generate/SKILL.md) | NOTICE files and third-party attributions for monorepo packages. | License compliance, release NOTICE updates. **Auto** |
| [`qv-error-code-reserve`](../qv-error-code-reserve/SKILL.md) | Reserve numeric error code blocks in the shared registry. | New package or external product, allocation expansion, occupied ranges. **Auto** |

---

## Documentation site

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-docs-update`](../qv-docs-update/SKILL.md) | Updates a package's documentation after a change to its code, in the package's `docs/users/`. | You added or changed a feature and the docs need to catch up. **Manual:** `/qv-docs-update` |

### OpenSpec (specification-driven changes to `docs/website`)

Third-party skills, kept under their upstream names. They need the `openspec` CLI.

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`openspec-explore`](../openspec-explore/SKILL.md) | Think through an idea or a problem before or during a change. | Requirements are still unclear. **Manual:** `/openspec-explore` |
| [`openspec-propose`](../openspec-propose/SKILL.md) | Create a change with its proposal, design, spec deltas, and tasks. | Starting a change. **Manual:** `/openspec-propose` |
| [`openspec-apply-change`](../openspec-apply-change/SKILL.md) | Implement the tasks of a change. | The change is ready to implement. **Manual:** `/openspec-apply-change` |
| [`openspec-update-change`](../openspec-update-change/SKILL.md) | Revise a change's artifacts and keep them coherent. | The plan changed. **Manual:** `/openspec-update-change` |
| [`openspec-sync-specs`](../openspec-sync-specs/SKILL.md) | Merge a change's spec deltas into the main specs. | Before opening the pull request. **Manual:** `/openspec-sync-specs` |
| [`openspec-archive-change`](../openspec-archive-change/SKILL.md) | Move a finished change to the local archive. | The change is implemented. **Manual:** `/openspec-archive-change` |

---

## Architecture proposals (QIP)

| Skill | Purpose | Use when |
|-------|---------|----------|
| [`qv-qip-triage`](../qv-qip-triage/SKILL.md) | Conservatively checks whether a change clearly needs a QIP before deeper implementation. | Planning or implementing contract, cross-package, delivery, or principle-impacting work; PR review. **Auto** |
| [`qv-qip-create`](../qv-qip-create/SKILL.md) | Drafts a Slack Canvas-ready QIP from a clear proposal or fuzzy idea. | Creating a QIP, shaping alternatives, consequences, and people to consult. **Manual:** `/qv-qip-create` |
| [`qv-qip-review`](../qv-qip-review/SKILL.md) | Reviews a QIP for approval readiness, consequences, principle conflicts, and consultation coverage. | Reviewing a QIP draft before posting or approval. **Auto** |

Rule nudge: `.cursor/rules/qip-triage.mdc`

---

## Quick picker

| You want to… | Skill |
|--------------|-------|
| Review any PR | `qv-pr-review` |
| Review a DevOps/CI PR | `qv-devops-pr-review` |
| Test a PR locally | `qv-pr-test` |
| See your open PRs | `qv-pr-mine` |
| SDK team PR board | `qv-sdk-pr-status` |
| DevOps team PR board | `qv-devops-pr-status` |
| Why CI/merge is blocked | `qv-devops-why-my-pr-not` |
| Run mobile tests on a device | `qv-mobile-test-dispatch` |
| Change or migrate CI for a package on the CI contract | `qv-ci-contract` |
| Write SDK PR body | `qv-sdk-pr-create` |
| Sync SDK models.ts from registry | `qv-sdk-update-models` |
| Write addon PR body | `qv-addon-pr-create` |
| SDK release changelog | `qv-sdk-changelog` |
| Addon release changelog | `qv-addon-changelog` |
| Roll out a new qvac-fabric version | `qv-fabric-rollout` |
| Backmerge after SDK release | `qv-sdk-backmerge` |
| Release the packages of a release train together | `qv-release-train` |
| Sync CLI/provider/OpenCode/OpenClaw to SDK | `qv-agent-stack-sync` |
| New SDK e2e tests | `qv-sdk-e2e-create` |
| Registry Autobase/HyperDB help | `qv-registry-autobase-patterns` |
| Publish a Solutions page from a use case | `qv-docs-solution-create` |
| Holepunch stack help | `qv-holepunch-dev` |
| Generate NOTICE files | `qv-notice-generate` |
| Reserve or inspect error code ranges | `qv-error-code-reserve` |
| Update a package's docs after a code change | `qv-docs-update` |
| Propose a spec-driven change to the docs website | `openspec-propose` |
| Check if a QIP is needed | `qv-qip-triage` |
| Draft a QIP | `qv-qip-create` |
| Review a QIP | `qv-qip-review` |
| Triage code-quality debt | `qv-quality-reporting` |
| List all skills | `qv-skill-list` (this file) |
