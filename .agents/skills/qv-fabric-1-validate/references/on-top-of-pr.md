# `--on-top-of-pr` — overlay on an open feature PR

Use this mode when the fabric change exists *because of* an open `tetherto/qvac` PR whose consumer code
needs it. Validating on a separate branch would leave that PR building against the published fabric until
the whole rollout lands. Both `/qv-fabric-1-validate` and `/qv-fabric-2-publish` read this file in this mode.

## Phase 1 — vet the target PR (Step 0)

```bash
gh pr view <n> --repo tetherto/qvac --json number,title,state,isDraft,headRefName,headRefOid,headRepositoryOwner,baseRefName,labels,files
```

Stop, with the reason, when:

| Condition | Why |
|---|---|
| not a `tetherto/qvac` PR | a fabric-repo PR is the change under validation, not the target |
| not `OPEN` | nothing to attach to |
| head repo is a fork | the overlay commit cannot be pushed there |
| base is not `main`, `release-*`, `feature-*` or `tmp-*` | the PR's own `pr-build-test.yml` (`workflow_run`) skips other bases, so the PR would show no build of the overlay; Step 6's dispatch would still run |
| already carries `vcpkg-overlays/ports/qvac-fabric/` or an `overlay-ports` key | re-applying doubles it |
| local checkout dirty, or not at `headRefOid` | the commit would sweep in unrelated work |

Check out the head with `gh pr checkout <n> --repo tetherto/qvac`. Do not rebase it.

## Phase 1 — Steps 2 and 4

- Step 2: no new branch; the overlay goes on the checked-out PR head.
- Step 4: assert against `HEAD` (`git diff --cached --stat HEAD`), not `origin/main`, whose diff would
  include every file the PR already changes.

## Phase 1 — the overlay commit (Step 5)

- The commit holds the Step 4 files and **nothing else**. Consumer fixes go in separate commits, or
  Phase 2's revert removes them with the overlay.
- Message:

  ```
  chore[notask]: overlay-validate fabric against qvac-fabric <VERSION>

  TEMPORARY. Pins the shared qvac-fabric overlay at <fabric-ref> so this PR builds against
  the unreleased fabric. /qv-fabric-2-publish reverts this commit before the dependency bump;
  the PR is meant to merge, this commit is not.

  Rollout-Overlay: qvac-fabric <VERSION> ref=<fabric-ref> sha=<fabric-sha>
  ```

  Do not write `DO NOT MERGE` here: the PR is meant to merge.
- It is someone else's branch. Show `git show --stat`, the PR and its head branch, then ask
  **Proceed** · **Abort** before pushing. Push append-only; never force-push.
- CI: dispatch `pr-build-test.yml` on the PR's head branch as in Step 6. Do not add or remove labels on
  someone else's PR unless the user approves it.

## Phase 2 — remove the overlay and bump, in one push

Run after the registry has published `<VERSION>`, before the bump.

1. `gh pr checkout <n>`, then pull — commits may have landed since Phase 1.
2. Find the overlay commits on the branch, newest first:

   ```bash
   git log --format="%h %ad %an %s" --date=short origin/main..HEAD -- vcpkg-overlays "packages/*/vcpkg-configuration.json"
   ```

   One commit and nothing else touching those paths → `git revert --no-commit <sha>`. Anything else (re-pins,
   a removal, a conflicting revert) → remove explicitly: `git rm -r vcpkg-overlays/ports/qvac-fabric` and
   Edit the `overlay-ports` key out of each config. Say which method was used and why. Commit the
   removal before the sweep; the bump is the second commit. After the revert, `git commit --no-edit`
   keeps git's `Revert "…"` message. After the explicit removal, `git add` the edited configs and
   `git commit -F <scratchpad>/<msg-file>` with `chore[notask]: remove the qvac-fabric <VERSION> validation overlay`.
3. Sweep, against the merge base (`git merge-base origin/main HEAD`, substituted as `<BASE>`):

   | Check | Passes when |
   |---|---|
   | overlay port gone | `git diff <BASE> -- vcpkg-overlays/ports/qvac-fabric` is empty |
   | no key anywhere | `git grep -l "overlay-ports" -- "**/vcpkg-configuration.json"` prints nothing |
   | nothing left behind | `git status --porcelain` is clean |

   `vcpkg-overlays/triplets/` and `toolchains/` stay, and so does any other change the feature PR makes
   to them or to a `vcpkg-configuration.json`; only `ports/qvac-fabric/` and the `overlay-ports` key are
   scaffolding.
4. Make the Phase 2b edits on this branch as a second commit (read versions off this branch and compare
   with `origin/main` first; if the branch is behind main, ask how to update it).
   On a minor bump, a consumer whose code on this PR needs the new fabric either moves its `@qvac/fabric*`
   ranges to the new minor in the same commit, or must not bump its own version on this PR: a merged
   consumer bump would auto-release it against the previous fabric. Ask which. Before a consumer whose
   ranges moved also bumps its version here, run the grep of `/qv-fabric-3-release` 3a check 6 for it
   against this branch's `HEAD` (the PR may add the dependency itself): if it names
   another roster package that has no release on the new minor on npm yet, it must not bump on this PR,
   and its bump waits for Phase 3. A consumer whose ranges
   move gets its changelog line in the same commit, under `## [Unreleased]`, worded as Phase 3b's first
   entry (`/qv-fabric-3-release` § Phase 3b); if the PR already has an `[Unreleased]` entry for that
   consumer, add the line to it rather than a second heading or a duplicate.
5. Show the revert and bump diff stats, the full `packages/fabric/` diff of the PR, and the sweep, then
   ask **Push to PR #<n>** · **Abort**, push once.
6. Tell the user the blast radius changed: merging the feature PR now also releases `@qvac/fabric`.
   Draft any PR comment and get approval before posting it.

Phase 2d does not run in this mode: the feature PR is meant to merge, and the revert above already removed
the overlay. After the merge, re-run the sweep against `origin/main` as confirmation.

If the target PR is closed or merged by Phase 2, fall back to the default path and say so.
