import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { variant, addonRun, providerRun, hosts } = JSON.parse(
  readFileSync(new URL('./ios-vm-artifacts.json', import.meta.url), 'utf8')
)

const workspace = process.env.GITHUB_WORKSPACE
if (!workspace) throw new Error('The iOS VM comparison requires GITHUB_WORKSPACE')

function download(run, artifact, directory) {
  execFileSync('gh', ['run', 'download', String(run), '-R', 'tetherto/qvac', '-n', artifact, '-D', directory], {
    stdio: 'inherit'
  })
}

function install(directory, destination, host, file, expectedSha) {
  const sha = createHash('sha256').update(readFileSync(join(directory, host, file))).digest('hex')
  if (sha !== expectedSha) throw new Error(`Unexpected ${variant} ${host} ${file} SHA-256: ${sha}`)
  mkdirSync(destination, { recursive: true })
  cpSync(join(directory, host), join(destination, host), { recursive: true })
  console.log(`iOS VM comparison ${variant} ${host} ${file} SHA-256 ${sha}`)
}

// A provider-only CI run exposes per-target artifacts. Stage those verified
// slices for the existing mobile installer and keep the original addon binary.
const staging = mkdtempSync(join(tmpdir(), 'qvac-ios-vm-'))
try {
  const addon = join(staging, 'addon')
  download(addonRun, 'prebuilds-llm-llamacpp', addon)
  for (const [host, slice] of Object.entries(hosts)) {
    const provider = join(staging, host)
    download(providerRun, slice.providerArtifact, provider)
    install(join(provider, 'packages/fabric/prebuilds'), join(workspace, 'dep-prebuilds'),
      host, 'qvac__fabric-ios.bare', slice.providerSha256)
    install(addon, 'prebuilds', host, 'qvac__llm-llamacpp.bare', slice.addonSha256)
  }
} finally {
  rmSync(staging, { recursive: true, force: true })
}
