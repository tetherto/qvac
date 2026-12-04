import test from 'brittle'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import stow from 'bare-stow'
import reactNative from 'bare-stow-target-react-native'
import { stowTargetOptions } from '@/commands/bundle/index'
import { readBundle } from '@/commands/bundle/read-bundle'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PHONES = ['ios-arm64', 'android-arm64']

function writeFile(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

test('stowTargetOptions: converts a React Native bundle only when iOS runs on JavaScriptCore', (t) => {
  const javascriptcore = { ios: { engine: 'javascriptcore' } }

  t.alike(
    stowTargetOptions('react-native', 'javascript', undefined, PHONES),
    javascriptcore,
    'by default'
  )
  t.alike(
    stowTargetOptions('react-native', 'javascript', 'javascriptcore', ['ios-arm64']),
    javascriptcore
  )
  t.is(stowTargetOptions('react-native', 'javascript', 'v8', PHONES), undefined)
  t.is(stowTargetOptions('react-native', 'javascript', undefined, ['android-arm64']), undefined)
  t.is(stowTargetOptions('bare-kit', 'kotlin', undefined, ['android-arm64']), undefined)
})

test('stowTargetOptions: runs a Swift bare-kit bundle on JavaScriptCore', (t) => {
  const javascriptcore = { engine: 'javascriptcore' }

  t.alike(stowTargetOptions('bare-kit', 'swift', undefined, ['ios-arm64']), javascriptcore)
  t.alike(stowTargetOptions('bare-kit', 'swift', undefined, ['darwin-arm64']), javascriptcore)
})

test('a React Native bundle for JavaScriptCore holds no ES module syntax', async (t) => {
  t.timeout(60_000)
  const dir = createProject(t)

  writeFile(
    path.join(dir, 'node_modules', 'cjs-pkg', 'package.json'),
    '{"name":"cjs-pkg","main":"index.js"}'
  )
  writeFile(
    path.join(dir, 'node_modules', 'cjs-pkg', 'index.js'),
    "exports.lazy = () => import('./lazy.js')\n"
  )
  writeFile(path.join(dir, 'node_modules', 'cjs-pkg', 'lazy.js'), "module.exports = 'lazy'\n")
  // Exported only for import, as the SDK's own subpaths are.
  writeFile(
    path.join(dir, 'node_modules', 'esm-pkg', 'package.json'),
    JSON.stringify({ name: 'esm-pkg', type: 'module', exports: { import: './index.js' } })
  )
  writeFile(
    path.join(dir, 'node_modules', 'esm-pkg', 'index.js'),
    "export const value = 'esm'\nexport const url = import.meta.url\n"
  )
  const entry = path.join(dir, 'app', 'entry.mjs')
  writeFile(
    entry,
    "import { lazy } from 'cjs-pkg'\nimport { value } from 'esm-pkg'\n" +
      'export default async function start() {\n  return [value, await lazy()]\n}\n'
  )

  const esm = await stowReactNative(entry, path.join(dir, 'v8'), undefined)
  t.ok(
    esm.some(({ source }) => /^export default/m.test(source)),
    'with V8 on both phones, the modules stay ES modules'
  )

  const modules = await stowReactNative(
    entry,
    path.join(dir, 'javascriptcore'),
    stowTargetOptions('react-native', 'javascript', undefined, PHONES)
  )
  t.is(modules.length, esm.length, 'the converted bundle holds the same modules')
  for (const { file, source } of modules) {
    t.absent(/^\s*(import|export)\b(?!\s*\()/m.test(source), `${file} has no import or export`)
    t.absent(/\bimport\s*\(/.test(source), `${file} has no import()`)
    t.absent(/\bimport\.meta\b/.test(source), `${file} has no import.meta`)
  }
})

test('a React Native bundle for JavaScriptCore imports the default of CommonJS as Bare does', async (t) => {
  t.timeout(60_000)
  const dir = createProject(t)

  // As @qvac/embed-llamacpp ships: its ES module entry imports the default of a
  // TypeScript-compiled CommonJS file that marks `__esModule` and has no default.
  writeFile(
    path.join(dir, 'node_modules', 'addon-pkg', 'package.json'),
    JSON.stringify({
      name: 'addon-pkg',
      exports: { '.': { import: './index.mjs', default: './index.js' } }
    })
  )
  writeFile(
    path.join(dir, 'node_modules', 'addon-pkg', 'index.mjs'),
    "import addon from './addon.js'\nconst { BertInterface } = addon\nexport const kind = BertInterface.kind\n"
  )
  writeFile(path.join(dir, 'node_modules', 'addon-pkg', 'index.js'), "module.exports = 'cjs'\n")
  writeFile(
    path.join(dir, 'node_modules', 'addon-pkg', 'addon.js'),
    '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\n' +
      'exports.BertInterface = void 0;\nclass BertInterface {}\n' +
      "BertInterface.kind = 'bert';\nexports.BertInterface = BertInterface;\n"
  )
  const entry = path.join(dir, 'app', 'entry.mjs')
  writeFile(
    entry,
    "import { kind } from 'addon-pkg'\nexport default function start() {\n  return kind\n}\n"
  )

  const bundle = await stowBundle(
    entry,
    path.join(dir, 'javascriptcore'),
    stowTargetOptions('react-native', 'javascript', undefined, PHONES)
  )
  const app = evaluateCommonJS(bundle, '/app/entry.mjs') as { default: () => unknown }
  t.is(app.default(), 'bert', 'the default import is the whole `exports`')
})

test('a top-level await fails a React Native bundle for JavaScriptCore, naming the module', async (t) => {
  t.timeout(60_000)
  const dir = createProject(t)
  const entry = path.join(dir, 'app', 'entry.mjs')
  writeFile(entry, 'await null\nexport default function start() {}\n')

  await t.execution(stowReactNative(entry, path.join(dir, 'v8'), undefined), 'V8 runs it')
  // bare-bundle-lower reports it as a SyntaxError.
  await t.exception.all(
    stowReactNative(
      entry,
      path.join(dir, 'javascriptcore'),
      stowTargetOptions('react-native', 'javascript', undefined, PHONES)
    ),
    /Top-level await cannot be lowered to CommonJS at file:\/\/.*\/app\/entry\.mjs/
  )
})

function createProject(t: { teardown: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'tmp-react-native-bundle-'))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** The bundle the React Native target writes, uncompressed to read it. */
async function stowBundle(
  entry: string,
  outDir: string,
  targetOptions: stow.TargetOptions | undefined
) {
  let bundlePath: string | undefined
  for await (const artifact of stow(
    pathToFileURL(entry).href,
    reactNative,
    pathToFileURL(outDir).href,
    { hosts: PHONES, compress: false, ...(targetOptions !== undefined && { targetOptions }) }
  )) {
    if (artifact.base !== undefined) bundlePath = fileURLToPath(artifact.url.href)
  }
  return readBundle(bundlePath!)
}

/** The script modules of the bundle the React Native target writes. */
async function stowReactNative(
  entry: string,
  outDir: string,
  targetOptions: stow.TargetOptions | undefined
) {
  const bundle = await stowBundle(entry, outDir, targetOptions)
  return Object.keys(bundle.files)
    .filter((file) => /\.[cm]?js$/.test(file))
    .map((file) => ({ file, source: bundle.read(file).toString() }))
}

/**
 * Runs the module of a bundle converted to CommonJS whose key ends with `file`,
 * and the modules it requires, as a CommonJS loader does, which is how Bare
 * loads them. Returns its `exports`.
 */
function evaluateCommonJS(bundle: Awaited<ReturnType<typeof readBundle>>, file: string) {
  const modules = new Map<string, { exports: unknown }>()
  const load = (key: string): unknown => {
    const cached = modules.get(key)
    if (cached) return cached.exports
    const module = { exports: {} as unknown }
    modules.set(key, module)
    const resolutions = (bundle.resolutions[key] ?? {}) as Record<string, unknown>
    const require = (specifier: string) => {
      const resolved = resolutions[specifier]
      if (typeof resolved !== 'string') throw new Error(`Unresolved '${specifier}' in ${key}`)
      return load(resolved)
    }
    new Function('module', 'exports', 'require', bundle.read(key).toString())(
      module,
      module.exports,
      require
    )
    return module.exports
  }
  const key = Object.keys(bundle.files).find((key) => key.endsWith(file))
  if (key === undefined) throw new Error(`No ${file} in the bundle`)
  return load(key)
}
