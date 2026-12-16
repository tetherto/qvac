#!/usr/bin/env node
// Lints the C/C++ a change touched in one package: clang-format on the changed lines, then clang-tidy (warnings as
// errors) on the changed sources in build/compile_commands.json. Run from the package directory after bare-make
// generate, as `node ../../scripts/ci/cpp-lint-changed.mjs --base <commit>`. With --generate "<command>" it runs that
// generate itself, and skips generate and lint when the change touched no C/C++ file in the package.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

const EXTENSIONS = 'c,cc,cpp,cxx,h,hh,hpp,hxx'
const SOURCE = /\.(c|cc|cpp|cxx)$/
const CPP = /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/

const { base, generate } = parseArgs({
  options: { base: { type: 'string' }, generate: { type: 'string' } }
}).values
// A value starting with "-" would reach git as an option.
if (!/^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/.test(base ?? ''))
  throw new Error(`--base '${base}' is not a commit`)

if (generate !== undefined) {
  if (
    !git(['diff', '--name-only', '--relative', base, 'HEAD', '--', '.']).some((f) => CPP.test(f))
  ) {
    console.log('No C/C++ file changed in this package; skipping generate and lint.')
    process.exit(0)
  }
  execFileSync(generate, { shell: true, stdio: 'inherit' })
}

const formatOk = checkFormat()
const tidyOk = runTidy()
if (!formatOk || !tidyOk) {
  console.log(
    `::error::C++ format ${formatOk ? 'passed' : 'failed'}, clang-tidy ${tidyOk ? 'passed' : 'failed'}`
  )
  process.exit(1)
}

function checkFormat() {
  const r = spawnSync(
    'git-clang-format',
    ['--binary', 'clang-format', '--extensions', EXTENSIONS, '--diff', base, '--', '.'],
    {
      stdio: 'inherit'
    }
  )
  if (r.status === 0) return true
  console.log(
    `::error title=Unformatted C++ files::Run git-clang-format --binary clang-format --extensions ${EXTENSIONS} ${base} -- .`
  )
  return false
}

function runTidy() {
  const changed = git([
    'diff',
    '--name-only',
    '--diff-filter=ACMR',
    '--relative',
    base,
    'HEAD',
    '--',
    '.'
  ])
  if (!changed.some((f) => SOURCE.test(f))) {
    console.log('No C/C++ sources changed in this package; skipping clang-tidy.')
    return true
  }
  const helper = readdirSync('build', { recursive: true })
    .map(String)
    .find((f) => f.endsWith('clang-tidy-helper.py'))
  if (!helper) throw new Error('clang-tidy-helper.py not found in build/')
  const tool = join('build', helper)
  const units = new Set(lines(tool, ['build/compile_commands.json', '--files']))
  const files = changed.filter((f) => SOURCE.test(f) && units.has(f))
  if (!files.length) {
    console.log('Changed sources are not in compile_commands.json; skipping clang-tidy.')
    return true
  }
  // The helper prints `clang-tidy -p <dir> ... --header-filter='<re>'`.
  const cmd = lines(tool, ['build/compile_commands.json', '--clang-tidy-cmd']).join(' ')
  const buildDir = (cmd.match(/^clang-tidy -p (\S+)/) || [])[1]
  const headerFilter = (cmd.match(/--header-filter='([^']+)'/) || [])[1]
  console.log(`Linting ${files.length} changed file(s):\n  ${files.join('\n  ')}`)
  const resourceDir = tidyResourceDir()
  const r = spawnSync(
    'clang-tidy',
    [
      '-p',
      buildDir,
      ...files,
      `--header-filter=${headerFilter}`,
      '--warnings-as-errors=*',
      ...(resourceDir ? [`--extra-arg=-resource-dir=${resourceDir}`] : [])
    ],
    {
      stdio: 'inherit'
    }
  )
  if (r.status === 0) return true
  console.log('::error title=Static analysis failed::clang-tidy found issues.')
  return false
}

// compile_commands.json carries the bare toolchain's -resource-dir, llvm-runtime's builtin headers. They follow the
// compiler's version, so a clang-tidy older than the compiler stops on builtins it does not know (avx512bmmintrin.h from
// llvm-runtime 23.1.6-1, included by any source that includes immintrin.h). clang-tidy parses with its own builtin
// headers instead, as the last -resource-dir wins. When it has none, the compile database's stay.
function tidyResourceDir() {
  const version = execFileSync('clang-tidy', ['--version'], { encoding: 'utf8' })
  const major = (version.match(/LLVM version (\d+)/) || [])[1]
  const exe = process.platform === 'win32' ? 'clang-tidy.exe' : 'clang-tidy'
  const found = (process.env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, exe))
    .find((file) => existsSync(file))
  const dir = major && found && join(dirname(realpathSync(found)), '..', 'lib', 'clang', major)
  if (!dir || !existsSync(join(dir, 'include', 'stddef.h'))) {
    console.log(
      `clang-tidy ${major ?? '(unknown version)'} has no builtin headers of its own; using the build's.`
    )
    return null
  }
  console.log(`clang-tidy ${major} parses with its own builtin headers in ${dir}.`)
  return dir
}

function git(args) {
  return lines('git', args)
}

function lines(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}
