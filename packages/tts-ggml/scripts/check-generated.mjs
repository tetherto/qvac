import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { npmCommand } = createRequire(import.meta.url)('./npm-cli.js')

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = path.join(packageRoot, 'src')
const handwrittenPaths = [
  'addon/',
  'addon-unavailable.js',
  'benchmarks/',
  'binding.js',
  'build/',
  'examples/',
  'node_modules/',
  'prebuilds/',
  'scripts/',
  'src/',
  'test/'
]

function run (command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    encoding: 'utf8',
    ...options
  })
  if (result.error) throw result.error
  return result
}

function walk (directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    return entry.isDirectory() ? walk(entryPath) : [entryPath]
  })
}

function isHandwritten (filePath) {
  return handwrittenPaths.some(
    (handwrittenPath) =>
      filePath === handwrittenPath || filePath.startsWith(handwrittenPath)
  )
}

const expectedOutputs = walk(sourceRoot)
  .filter((filePath) => filePath.endsWith('.ts') && !filePath.endsWith('.d.ts'))
  .flatMap((filePath) => {
    const sourcePath = path.relative(sourceRoot, filePath)
    const outputBase = sourcePath.slice(0, -'.ts'.length)
    return [`${outputBase}.js`, `${outputBase}.d.ts`]
  })
  .map((filePath) => filePath.split(path.sep).join('/'))

const trackedResult = run('git', ['ls-files', '--', '*.js', '*.d.ts'])
if (trackedResult.status !== 0) {
  process.stderr.write(trackedResult.stderr)
  process.exit(trackedResult.status ?? 1)
}

const trackedGeneratedOutputs = trackedResult.stdout
  .trim()
  .split('\n')
  .filter(Boolean)
  .filter((filePath) => !isHandwritten(filePath))

const generatedOutputs = [...new Set([...expectedOutputs, ...trackedGeneratedOutputs])].sort()

// The outputs are rebuilt from scratch, so a stale file cannot pass for a
// generated one. Every existing output is copied aside before any is removed;
// if a copy fails, nothing has been deleted yet. An output that did not exist
// before the build is recorded as absent, so a failed build that emitted it
// anyway (tsc emits despite type errors) does not leave it behind, and a file
// that merely lacks a copy is never mistaken for one.
const snapshotRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-ggml-generated-'))
const snapshotted = new Set()
const absent = new Set()
let removing = false
let built = false
try {
  for (const outputPath of generatedOutputs) {
    const outputFile = path.join(packageRoot, outputPath)
    if (!fs.existsSync(outputFile)) {
      absent.add(outputPath)
      continue
    }
    const snapshotFile = path.join(snapshotRoot, outputPath)
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true })
    fs.copyFileSync(outputFile, snapshotFile)
    snapshotted.add(outputPath)
  }
  removing = true
  for (const outputPath of snapshotted) {
    fs.rmSync(path.join(packageRoot, outputPath))
  }
  const [command, args] = npmCommand(['run', 'build:ts'])
  const buildResult = run(command, args, { stdio: 'inherit' })
  if (buildResult.status !== 0) process.exitCode = buildResult.status ?? 1
  else built = true
} finally {
  if (removing && !built) restoreOutputs()
  fs.rmSync(snapshotRoot, { recursive: true, force: true })
}
if (!built) process.exit(process.exitCode || 1)

function restoreOutputs () {
  for (const outputPath of absent) {
    fs.rmSync(path.join(packageRoot, outputPath), { force: true })
  }
  for (const outputPath of snapshotted) {
    const outputFile = path.join(packageRoot, outputPath)
    fs.mkdirSync(path.dirname(outputFile), { recursive: true })
    fs.copyFileSync(path.join(snapshotRoot, outputPath), outputFile)
  }
}

const statusResult = run('git', [
  'status',
  '--short',
  '--untracked-files=all',
  '--',
  ...generatedOutputs
])
if (statusResult.status !== 0) {
  process.stderr.write(statusResult.stderr)
  process.exit(statusResult.status ?? 1)
}

if (statusResult.stdout) {
  console.error('Generated wrapper files are stale or incomplete:')
  process.stderr.write(statusResult.stdout)
  console.error('Run `npm run build:ts` and commit the generated changes.')
  process.exit(1)
}

console.log('Generated wrapper files are up to date.')
