# Swift source release preparation

`publish-swift.yml` runs from an existing `sdk-v<version>` tag. Its macOS build
job has read-only repository access and no publishing environment or OIDC
permission. It compiles the SDK and inference sources from that commit,
generates the client, builds native profiles, and links an iOS/macOS consumer
against the archives staged locally. The final package uses the corresponding
GitHub release URLs; its source and native archive checksums are the same ones
used by the local consumer.

Only after that test passes does the build upload a workflow artifact. The
separate publisher requires approval of the `swift` environment. It checks
the artifact's ID, run, source and digest, verifies all files and existing
public assets, attests the final package and checksum list together, then
attaches the files to the source release. The publisher installs no dependencies
and never extracts or executes the package. The consumer repository's reviewed PR,
second dispatch and manual publication remain separate.

## Refresh reviewed dependencies

The release install uses npm 11.20.0 and the committed lock in
`release-dependencies/`. It installs only from that lock with lifecycle scripts
disabled. Refresh scans both workspace trees for native hosts, including
transitive Fabric. The lock check requires matching, non-optional root packages
for iOS and both macOS architectures, plus Fabric itself. It also requires
the SDK to resolve the local inference workspace built from the tag. The install
includes macOS binaries for every locked esbuild version. Bundling never
installs missing packages.
`--force` permits the explicitly selected iOS and both macOS architectures,
while optional platform downloads remain omitted. Integrity checks remain on.

Refresh the lock in the same reviewed change as an SDK/inference version or
dependency change, from the repository root:

```sh
npm exec --yes --ignore-scripts --logs-dir=/dev/null --package=npm@11.20.0 -- node packages/sdk-swift/ci/release-dependencies.mjs refresh
```

Refresh reads package metadata and writes the lock without building or publishing.
Review the generated manifest and lock, including the native package versions.
The SDK's `verify:deps` target and Swift release trains compare the committed
lock with the committed SDK and inference manifests before publishing or tagging.
To check a local commit offline, use
`node packages/sdk-swift/ci/release-dependencies.mjs check`. This reads `HEAD`
because CI installs can rewrite working copies of the manifests. Release-time
installation also checks the files on disk.

The consumer uses the revisions in `../Package.resolved` as direct requirements,
checks the complete resolved graph against those pins, and disables automatic
resolution for both builds. Refresh that file in a reviewed dependency change,
never as a fallback in the release workflow. Public package version ranges are
unchanged; the pins freeze this release's build/test inputs.

## Interrupted publication

GitHub release asset uploads are not atomic. All files are tested before the
first public upload, but a network or API failure can still interrupt the upload.
Retry the publisher with the **same tested workflow artifact**, retained for 14
days. It skips an existing asset only when its SHA-256 digest matches exactly,
uploads missing files without overwrite, and uploads the checksum list last.
Unexpected, duplicate or mismatched assets stop publication before another file
is uploaded. Do not delete assets, rebuild over a partially published version,
or grant a tag bypass to repair a failed run.

A retry verifies the source and signer of both the package ZIP and checksum
list before trusting the native asset digests. If the consumer tag exists,
it must point to the merged commit of the same-repository `release/<version>`
PR into `main`. Its original PR head must have exactly one matching `Source`
trailer. The merge message need not carry that trailer. An SDK tag cut before
these workflow changes still uses its original workflow.

Reusable callers must grant `actions: read` for artifact metadata verification,
as well as the publisher's `contents: write`, `id-token: write` and
`attestations: write` permissions. The build job reduces these to `contents: read`.

## Offline validation

```sh
node --test .github/scripts/test/swift-publish-policy.test.mjs packages/sdk-swift/ci/release-artifacts.test.mjs packages/sdk-swift/ci/release-dependencies.test.mjs
actionlint .github/workflows/publish-swift.yml
```

These fixtures do not build the SDK, call GitHub, upload assets or publish tags.
