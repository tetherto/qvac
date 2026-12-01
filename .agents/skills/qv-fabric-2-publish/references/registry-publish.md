# Registry publish — `tetherto/qvac-registry-vcpkg`

Read by `/qv-fabric-2-publish` Phase 2a, Steps 3–5: Step 3 is the edits ("New version" or "Rebuild"),
Step 4 the local verification, Step 5 opening the PR. Merging the registry PR is what publishes
`<VERSION>` (or `<VERSION>#<n>`) to every consumer.

## Step 3 — New version (`<VERSION>`)

Branch `qvac-fabric-<VERSION>` from the registry's default branch.

- `ports/qvac-fabric/portfile.cmake`: change `SHA512` to the tag tarball's hash, in the
  `vcpkg_from_github` with `REPO tetherto/qvac-fabric-llm.cpp` (the CUDA block's `REPO NVIDIA/cutlass`
  call has its own `SHA512`; leave it). **That is the only edit.** `REF v${VERSION}` is parameterized
  off the port's `vcpkg.json`; never write a literal tag.
- `ports/qvac-fabric/vcpkg.json`: `"version": "<VERSION>"`, and remove `port-version` if the previous
  release was a rebuild (a new version starts at 0).
- Commit the two port edits first: `x-add-version` records the port's git-tree from the committed
  `HEAD`, not from the working tree, and only warns about uncommitted changes.
- Versions DB — never hand-edit. Pass the registry clone's absolute paths, then amend the two versions
  files into that commit:

  ```bash
  vcpkg --x-builtin-ports-root=<registry-clone>/ports --x-builtin-registry-versions-dir=<registry-clone>/versions x-add-version qvac-fabric
  ```

  Without `--x-builtin-ports-root`, vcpkg looks in its own root's `ports/` and fails with `qvac-fabric
  does not exist`. Keep the `"port-version": 0` it writes on the new entry; every entry in that file
  carries the key. Re-run it, same flags plus `--verbose`, as a completeness check: it must report the version as already present and
  update no files. If it rewrites the file or asks for `--overwrite-version`, the entry is wrong — fix
  it, never force it. There is no `--verify` switch.

Expected diff — anything else is noise:

```
ports/qvac-fabric/portfile.cmake | 2 +-     SHA512 only
ports/qvac-fabric/vcpkg.json     | 2 +-     version (3 lines when a port-version is dropped)
versions/baseline.json           | 2-4      baseline version and its port-version
versions/q-/qvac-fabric.json     | 5 +++++  pure insertion
```

`qvac-fabric.json` must be a pure insertion; a deletion means a published entry was modified — revert
that hunk. After any amend, `git rev-parse HEAD:ports/qvac-fabric` must equal the new entry's
`git-tree`.

Title: `bump[qvac-fabric]: publish <VERSION>`, prefixed with the ticket when the user gave one.

## Step 3 — Rebuild of the same source (`<VERSION>#<n>`)

A recipe change with no new fabric tag (e.g. stripping release modules). Branch
`fabric-<VERSION>-<what>`. Often the PR already exists (it was what Phase 1 `--registry-pr` validated);
then only check it, and add the versions DB entry if it is missing.

- `portfile.cmake`: the recipe change. `REF` and `SHA512` stay.
- `vcpkg.json`: add or increment `"port-version": <n>`.
- `x-add-version` as above; the diff adds the recipe hunk instead of the SHA512 line.
- A recipe change that adds kernels, backends or link dependencies changes package sizes: Phase 1's size
  check must have passed for it.

Title: `fix[qvac-fabric]: <what changed> (<VERSION>#<n>)`.

## Step 4 — Local verification — mandatory, isolated, reported

A clean exit is not evidence. vcpkg's plan is satisfied by any installed version, so a shared install
root that already holds an older `qvac-fabric` exits 0 in microseconds having fetched and built nothing,
and vcpkg's default binary cache restores an unchanged ABI without building.

**Isolate the roots** under `<scratchpad>/vcpkg-verify-<VERSION>` and clear the binary sources. The
registry and the fabric repo are both public, so the build needs no token: run it with the token
variables removed from its environment (`env -u NPM_TOKEN -u HF_TOKEN -u GH_TOKEN -u GITHUB_TOKEN`),
since the fabric's CMake runs with network access. That is not a sandbox: the `gh` keyring, the ssh
agent and token files under `~` stay reachable. Never put a token on a command line, in a file or in output.

Host triplet from `uname -sm`: `Darwin arm64` → `arm64-osx`, `Darwin x86_64` → `x64-osx`,
`Linux x86_64` → `x64-linux`, `Linux aarch64` → `arm64-linux`.

```bash
env -u NPM_TOKEN -u HF_TOKEN -u GH_TOKEN -u GITHUB_TOKEN vcpkg install qvac-fabric --overlay-ports=<registry-clone>/ports --triplet <host-triplet> --binarysource=clear --x-install-root=<tmp>/installed --x-buildtrees-root=<tmp>/bt --x-packages-root=<tmp>/pkg --downloads-root=<tmp>/dl
```

The separate downloads root keeps vcpkg from reusing a cached tarball; a re-run needs a fresh one too,
or the `Downloading` line below never appears.

All three must appear in the log, each naming `<VERSION>`:

| Log line | Proves |
|---|---|
| `Downloading …/archive/v<VERSION>.tar.gz` and `Successfully downloaded` | the new tag was fetched (rebuilds: the source is reused, so check the build line) |
| `Building qvac-fabric[…]:<host-triplet>@<VERSION>` | the plan resolved the new version, and the SHA512 matched |
| `All requested installations completed successfully` | the port builds |

A real build takes minutes. If `git rev-parse HEAD:ports/qvac-fabric` is unchanged after an amend, the
result still holds; if the `ports/` tree changed, re-run.

## Step 5 — Opening the PR

Check the PR text as `/qv-fabric-rollout` § PR descriptions says (links, accuracy, concision). Then show
the diff stat, the verification result and the PR text, and ask **Proceed** · **Abort** before pushing
and creating it. Recheck the rendered links once it exists. The body states how it was verified — version, triplet, isolated roots, the three
log lines — or says plainly that local verification was skipped and why. Silence reads as "verified".
The registry PR is merged by its reviewers, never by this skill.
