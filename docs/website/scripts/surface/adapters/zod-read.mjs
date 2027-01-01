/**
 * Reads descriptions and defaults from Zod schemas. Runs in its own process,
 * because it loads modules of the package that is read.
 *
 * Input, in the file given as argument: [{ module, variable, steps }], where a
 * step is the name of a field or the position in a list of schemas. Output, in
 * the second file: the answers in the same order, `null` when the path is not in
 * the schema, `false` when the variable is not a schema.
 *
 * Runs with Bun: a schema that its module does not export is exported while the
 * module loads, so that the texts are always read from the schema itself.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { plugin } from 'bun'

const [input, output] = process.argv.slice(2)
const questions = JSON.parse(readFileSync(input, 'utf-8'))

const PREFIX = '__surface_'
const wanted = new Map()
for (const { module, variable } of questions) wanted.set(module, (wanted.get(module) ?? new Set()).add(variable))
plugin({
  name: 'hidden-schemas',
  setup(build) {
    const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    build.onLoad({ filter: new RegExp(`^(${[...wanted.keys()].map(escape).join('|')})$`) }, ({ path }) => ({
      contents: `${readFileSync(path, 'utf-8')}\nexport { ${[...wanted.get(path)].map((name) => `${name} as ${PREFIX}${name}`).join(', ')} }\n`,
      loader: path.endsWith('ts') ? 'ts' : 'js',
    }))
  },
})

const defOf = (schema) => schema?._zod?.def ?? schema?.def

/** The schemas directly inside another one, except the fields of an object. */
function inside(schema) {
  const def = defOf(schema)
  if (!def) return []
  if (def.type === 'lazy') return [def.getter()]
  if (def.type === 'pipe') return [def.in, def.out]
  if (def.type === 'record') return [def.keyType, def.valueType]
  if (def.type === 'intersection') return [def.left, def.right]
  if (def.type === 'array') return [def.element]
  return def.options ?? def.items ?? (def.innerType ? [def.innerType] : [])
}

/** The first field with this name, without entering other fields. */
function field(schema, name) {
  let level = [schema]
  for (let depth = 0; level.length > 0 && depth < 12; depth++) {
    for (const item of level) {
      // A group of fields that several schemas share is a plain object.
      const shape = defOf(item)?.shape ?? (Object.getPrototypeOf(item) === Object.prototype ? item : undefined)
      if (shape && Object.hasOwn(shape, name)) return shape[name]
    }
    level = level.flatMap(inside)
  }
  return undefined
}

/** The schema at a position of a union or a tuple, through what wraps it. */
function at(schema, position, next) {
  let level = [schema]
  for (let depth = 0; level.length > 0 && depth < 12; depth++) {
    for (const item of level) {
      const def = defOf(item)
      const list = def?.options ?? def?.items
      if (list?.[position] && (next === undefined || field(list[position], next))) return list[position]
    }
    level = level.flatMap(inside)
  }
  return schema
}

function facts(schema) {
  const found = {}
  for (let item = schema, depth = 0; item && depth < 12; depth++) {
    const def = defOf(item)
    found.description ??= item.description
    if (found.default === undefined && (def?.type === 'default' || def?.type === 'prefault')) {
      const value = def.defaultValue
      if (value !== undefined && typeof value !== 'function') found.default = JSON.stringify(value)
    }
    item = def?.innerType ?? (def?.type === 'pipe' ? def.in : undefined)
  }
  return found
}

const modules = new Map()
const answers = []
for (const { module, variable, steps } of questions) {
  if (!modules.has(module)) {
    modules.set(module, await import(module).catch((error) => ({ failed: String(error?.message ?? error) })))
  }
  let schema = modules.get(module)[`${PREFIX}${variable}`]
  steps.forEach((step, index) => {
    schema = schema && (typeof step === 'number' ? at(schema, step, steps.slice(index + 1).find((next) => typeof next === 'string')) : field(schema, step))
  })
  answers.push(schema === undefined || schema === null ? null : defOf(schema) ? facts(schema) : false)
}
const failed = [...modules].flatMap(([module, { failed: message }]) => (message ? [{ module, message }] : []))
writeFileSync(output, JSON.stringify({ answers, failed }))
process.exit(0)
