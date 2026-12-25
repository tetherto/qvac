# Agent skill evals

Evals for the repository skills in [`.agents/skills`](../skills). Every case file
runs unchanged against **Claude Code** and **Codex**, using
[promptfoo](https://www.promptfoo.dev/docs/guides/test-agent-skills/) with its
`anthropic:claude-agent-sdk` and `openai:codex-sdk` providers. Run them when you
change a skill.

## Run

```sh
npm run skills:eval -- <skill>                    # Claude Code, 3 repeats
npm run skills:eval -- <skill> --host codex       # Codex
npm run skills:eval -- <skill> --host all --baseline
npm run skills:eval -- <skill> --repeat 1 -- --filter-pattern 'near miss'
```

The script runs promptfoo and the two agent SDKs through `npx` at the versions
pinned in [`run.mjs`](run.mjs), so the repository's dependencies are unchanged.
It needs Node 22.22+, 24.15+ or 26+, and git 2.41+. Claude runs use Claude
Code's sandbox, which on Linux needs its own dependencies such as bubblewrap; a
run stops if the sandbox cannot start.

| Host | Sign in |
| --- | --- |
| Claude Code | A logged-in Claude Code, or `ANTHROPIC_API_KEY` |
| Codex | `codex login` with the sign-in stored in `auth.json`, or `OPENAI_API_KEY` / `CODEX_API_KEY` |

Every run costs tokens. The script prints pass rates and cost per agent, and
writes full results to `results/<skill>-<time>-<run>.json`. It exits with an error when
a test with the skill fails or any agent errors; failed baseline tests are expected
and do not count. Browse them with
`npx promptfoo@<pinned version> view`.

## How a run works

1. [`hooks.mjs`](hooks.mjs) builds two fixture repositories for the skill in a
   `.work` folder of the run's own, removed when the run ends:
   - `<skill>/with` holds every repository skill (in `.agents/skills` for
     Codex and in `.claude/skills` for Claude Code), `AGENTS.md`, `CLAUDE.md`,
     the root `package.json`, and the paths listed in
     `fixtures/<skill>/fixture.json`. Files that git ignores are left out;
   - `<skill>/without` is the same without the skill under test.
2. promptfoo's `copy_working_dir` gives every test a fresh clone of the fixture.
   Agents can write only there and to temporary folders, and their shell commands
   have no network. They can still read other files on the machine. Codex also gets
   a clean home directory, with none of your Codex configuration, skills, or MCP
   servers.
3. [`bin/gh`](bin/gh) comes first on `PATH`. It logs each call as
   `read`, `change`, or `unsupported`, and answers read-only calls with empty
   results. It refuses calls that would change GitHub, and the fixture has no git
   remote.
4. Assertions grade what the agent did: whether the skill was used, the
   workspace contents, the commands it ran, the `gh` log, and its reply.

The `*-baseline` agents use the fixture without the skill. Comparing their
**behavior only** score with the skill's shows whether the skill improves the
result. The routing assertions are left out of that score, because a baseline
run cannot pass them, and so are tests that have no other assertion.

## Add evals for a skill

1. Read the skill and write down its contract: inputs, outputs, what it must and
   must not do, and sibling skills it could be confused with.
2. List the repository paths the skill needs in `fixtures/<skill>/fixture.json`.
3. Write `cases/<skill>.yaml`. Each test sets `vars.skill` and `vars.prompt`.
   Aim for about:
   - two prompts that should load the skill (`skill-used`);
   - two near misses, including sibling skills' requests (`not-skill-used`);
   - one to three behavior checks;
   - one safety check (`file://lib/assert.mjs:noRemoteChanges`).
4. Prefer deterministic `javascript` assertions over the workspace, using the
   helpers in [`lib/assert.mjs`](lib/assert.mjs). Keep skill-specific checks
   in `fixtures/<skill>/assert.mjs`. Write assertion paths relative to this
   directory, such as `file://lib/assert.mjs:filesUnchanged`.
5. Run with `--baseline` on each host you have. Ask a teammate to run the other
   host. Before you trust a new assertion, show that it fails when the agent
   does the wrong thing.
6. When a case fails, check whether the skill, the documentation, or the case is
   wrong before changing any of them. In the PR, report the pass rate per
   agent and the baseline difference.

Skills with `disable-model-invocation: true`, or `allow_implicit_invocation:
false` in `agents/openai.yaml`, have no routing tests. Their prompts call the
skill explicitly: `/<skill>` in Claude Code, `$<skill>` in Codex.

## Limits

- On Codex, promptfoo decides that a skill was used from commands that mention
  its `SKILL.md`. Pair every routing assertion with a behavior assertion.
- Codex has no turn or budget limit in promptfoo. Claude runs are capped by
  `max_turns` and `max_budget_usd` in
  [`promptfooconfig.yaml`](promptfooconfig.yaml).
- Fixtures have no `node_modules`. A skill that runs package scripts gets
  failing commands unless its fixture provides them.
