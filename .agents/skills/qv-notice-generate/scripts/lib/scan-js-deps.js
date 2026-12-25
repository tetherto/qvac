'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { buildNpmrc, REPO_ROOT, PACKAGES_DIR } = require('./config')
const { exec, sortByName } = require('./utils')

// ---------------------------------------------------------------------------
// Ensure license-checker is available
// ---------------------------------------------------------------------------
function ensureLicenseChecker () {
  try {
    exec('which license-checker', { stdio: 'ignore' })
  } catch {
    console.log('  Installing license-checker...')
    exec('npx --yes license-checker --production --json --help', { stdio: 'ignore' })
  }
}

// ---------------------------------------------------------------------------
// Write .npmrc into target dir (already gitignored by packages/**/.npmrc)
// ---------------------------------------------------------------------------
function writeNpmrc (pkgDir) {
  const npmrcPath = path.join(pkgDir, '.npmrc')
  fs.writeFileSync(npmrcPath, buildNpmrc())
  return npmrcPath
}

// ---------------------------------------------------------------------------
// Packages released together (nx.json release groups) ship at their workspace
// versions, so a package's range on one of them can name a version npm does
// not have yet when its NOTICE is generated for the release.
// ---------------------------------------------------------------------------
function readReleasedTogether () {
  const nxJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'nx.json'), 'utf8'))
  const groups = nxJson.release?.groups || {}
  return new Set(Object.values(groups).flatMap((group) => group.projects || []))
}

function readWorkspaceManifests () {
  const byName = new Map()
  for (const entry of fs.readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(PACKAGES_DIR, entry.name)
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      if (manifest.name) byName.set(manifest.name, { dir, manifest })
    } catch { /* not a package */ }
  }
  return byName
}

function productionDependencyNames (manifest) {
  return [
    ...Object.keys(manifest.dependencies || {}),
    ...Object.keys(manifest.optionalDependencies || {})
  ]
}

// The released-together packages that `manifest` reaches through production
// dependencies, followed through each such sibling's own manifest.
function collectWorkspaceSiblings (manifest, manifestsByName, releasedTogether) {
  const siblings = new Set()
  if (!releasedTogether.has(manifest.name)) return siblings
  const queue = [manifest]
  while (queue.length) {
    for (const name of productionDependencyNames(queue.pop())) {
      if (siblings.has(name) || name === manifest.name) continue
      if (!releasedTogether.has(name) || !manifestsByName.has(name)) continue
      siblings.add(name)
      queue.push(manifestsByName.get(name).manifest)
    }
  }
  return siblings
}

// Install `pkg` in a temporary directory with its released-together siblings
// taken from `npm pack` tarballs of the workspace, so nothing in the
// repository is rewritten and `--omit=dev` applies to the whole tree (a
// linked sibling would bring its own node_modules, dev packages included).
// The caller owns `scanDir` and removes it, so a failed pack or install
// leaves no tarball or token-bearing .npmrc behind.
function installWithWorkspaceSiblings (pkg, siblings, manifestsByName, scanDir) {
  const tarballs = {}
  for (const name of siblings) {
    const out = exec(
      `npm pack --ignore-scripts --json --pack-destination "${scanDir}"`,
      { cwd: manifestsByName.get(name).dir }
    )
    // npm 10 prints an array, npm 12 an object keyed by package name.
    const [packed] = Object.values(JSON.parse(out))
    tarballs[name] = `file:${path.join(scanDir, packed.filename)}`
  }

  const withTarballs = (deps) => deps && Object.fromEntries(
    Object.entries(deps).map(([name, range]) => [name, tarballs[name] || range])
  )
  const manifest = {
    name: pkg.name,
    version: pkg.version,
    private: true,
    dependencies: withTarballs(pkg.dependencies),
    optionalDependencies: withTarballs(pkg.optionalDependencies),
    overrides: tarballs
  }
  fs.writeFileSync(path.join(scanDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  writeNpmrc(scanDir)
  exec('npm install --ignore-scripts --omit=dev --omit=peer', { cwd: scanDir })
}

// Walk `npm ls --json`. Skip extraneous / invalid / missing nodes so peer
// auto-installs (React Native, Metro, Babel) never land in NOTICE.
function collectInstalledProductionKeys (tree, into = new Set(), nameFromKey) {
  if (!tree || typeof tree !== 'object') return into
  if (tree.extraneous || tree.invalid === true || tree.missing) return into
  const name = tree.name || nameFromKey
  if (name && tree.version) into.add(`${name}@${tree.version}`)
  const deps = tree.dependencies
  if (deps && typeof deps === 'object') {
    for (const [depName, child] of Object.entries(deps)) {
      collectInstalledProductionKeys(child, into, depName)
    }
  }
  return into
}

function npmLsProductionTree (pkgDir) {
  try {
    return JSON.parse(
      exec('npm ls --omit=dev --omit=peer --all --json', { cwd: pkgDir })
    )
  } catch (err) {
    const out = err.stdout
    if (typeof out === 'string' && out.trim().startsWith('{')) {
      return JSON.parse(out)
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// Scan JS production dependencies in a package directory
// dry-run only skips writing NOTICE files — scanning runs fully.
// Returns: [{ name, version, license, url }]
// ---------------------------------------------------------------------------
async function scanJsDeps (pkgDir, log) {
  const pkgJsonPath = path.join(pkgDir, 'package.json')
  if (!fs.existsSync(pkgJsonPath)) {
    log.push(`[JS] No package.json in ${pkgDir}, skipping`)
    return []
  }

  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
  const deps = pkg.dependencies || {}
  if (Object.keys(deps).length === 0) {
    log.push(`[JS] No dependencies in ${pkgDir}, skipping`)
    return []
  }

  ensureLicenseChecker()

  const manifestsByName = readWorkspaceManifests()
  const siblings = collectWorkspaceSiblings(pkg, manifestsByName, readReleasedTogether())

  // Write .npmrc for private registry access
  const npmrcPath = writeNpmrc(pkgDir)
  let scanDir = pkgDir

  try {
    if (siblings.size > 0) {
      console.log(`  npm install with workspace ${[...siblings].join(', ')} for ${path.basename(pkgDir)}...`)
      try {
        scanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-notice-'))
        installWithWorkspaceSiblings(pkg, siblings, manifestsByName, scanDir)
      } catch (err) {
        log.push(`[JS] npm install with workspace siblings failed for ${pkgDir}: ${err.message}\n${err.stderr || ''}`)
        return []
      }
    } else {
      // Fresh tree: a prior peer install leaves extraneous packages that
      // --omit=peer will not prune, and license-checker would list them.
      fs.rmSync(path.join(pkgDir, 'node_modules'), { recursive: true, force: true })

      console.log(`  npm install --ignore-scripts --omit=dev --omit=peer in ${path.basename(pkgDir)}...`)
      try {
        exec('npm install --ignore-scripts --omit=dev --omit=peer', { cwd: pkgDir, stdio: 'ignore' })
      } catch (err) {
        log.push(`[JS] npm install failed in ${pkgDir}: ${err.message}`)
        return []
      }
    }

    let rawJson
    try {
      rawJson = exec(
        'npx --yes license-checker --production --json --excludePrivatePackages',
        { cwd: scanDir }
      )
    } catch (err) {
      log.push(`[JS] license-checker failed in ${pkgDir}: ${err.message}`)
      return []
    }

    let productionKeys
    try {
      productionKeys = collectInstalledProductionKeys(npmLsProductionTree(scanDir))
    } catch (err) {
      log.push(`[JS] npm ls failed in ${pkgDir}: ${err.message}`)
      return []
    }

    const data = JSON.parse(rawJson)
    const results = []
    let dropped = 0

    for (const [nameVersion, info] of Object.entries(data)) {
      // license-checker keys are "name@version"
      const atIdx = nameVersion.lastIndexOf('@')
      if (atIdx <= 0) continue

      const name = nameVersion.substring(0, atIdx)
      const version = nameVersion.substring(atIdx + 1)

      // Skip the package itself
      if (name === pkg.name) continue

      if (!productionKeys.has(nameVersion)) {
        dropped++
        continue
      }

      const license = typeof info.licenses === 'string'
        ? info.licenses
        : Array.isArray(info.licenses)
          ? info.licenses.join(', ')
          : 'Unknown'

      const url = info.repository || info.url || ''

      results.push({ name, version, license, url })
    }

    if (dropped > 0) {
      log.push(`[JS] dropped ${dropped} extraneous/peer packages from ${path.basename(pkgDir)} NOTICE`)
    }

    return results.sort(sortByName)
  } finally {
    // Clean up .npmrc (it's gitignored but tidy up)
    try { fs.unlinkSync(npmrcPath) } catch { /* ignore */ }
    if (scanDir !== pkgDir) fs.rmSync(scanDir, { recursive: true, force: true })
  }
}

module.exports = { scanJsDeps, collectInstalledProductionKeys, collectWorkspaceSiblings }
