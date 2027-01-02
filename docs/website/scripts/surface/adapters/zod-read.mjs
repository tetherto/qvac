/**
 * Reads descriptions and defaults from Zod schemas, and the comments above
 * their fields. Runs in its own process,
 * because it loads modules of the package that is read.
 *
 * Input, in the file given as argument: [{ module, variable, steps }], where a
 * step is the name of a field or the position in a list of schemas. Output, in
 * the second file: the answers in the same order, `null` when the path is not in
 * the schema, `false` when the variable is not a schema.
 *
 * Runs with Bun: a schema that its module does not export is exported while the
 * module loads, so that the texts are always read from the schema itself. A
 * comment is not in the schema, so the module gives it to the object with the
 * fields, under a symbol for each field. Zod ignores a symbol and copies it, so
 * the comment stays when a schema extends another one.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { plugin } from 'bun'
import ts from 'typescript'

const [input, output] = process.argv.slice(2)
const { root, questions } = JSON.parse(readFileSync(input, 'utf-8'))

const PREFIX = '__surface_'
const wanted = new Map()
for (const { module, variable } of questions) wanted.set(module, (wanted.get(module) ?? new Set()).add(variable))

const commentOf = (name) => Symbol.for(`surface:${name}`)

/** The name of the function that a module uses. It is global, because a module has no other way to reach this one. */
const KEEP = `${PREFIX}keep`
globalThis[KEEP] = (fields, comments) => {
  for (const [name, comment] of Object.entries(comments)) {
    // A field with no comment does not take the one of the field that it replaces.
    if (defOf(fields[name])) fields[commentOf(name)] = comment ?? undefined
  }
  return fields
}

const nameOf = (item) => (item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) ? item.name.text : undefined)

/** The comment of documentation right above a field, without its tags. */
function commentAbove(item) {
  const own = item.jsDoc?.at(-1)
  if (!own) return undefined
  const text = (ts.getTextOfJSDocComment(own.comment) ?? '').trim()
  const tag = (name) => own.tags?.find(({ tagName }) => tagName.text === name)
  const value = (found) => found && (ts.getTextOfJSDocComment(found.comment) ?? '').trim()
  return { ...(text && { description: text }), ...(tag('deprecated') && { deprecated: value(tag('deprecated')) }) }
}

/** The code of a module, where each object with a comment above a field keeps it. */
function withComments(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true)
  const edits = []
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const named = node.properties.flatMap((item) => (ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item)) && nameOf(item) !== undefined ? [[nameOf(item), commentAbove(item)]] : [])
      // Without a comment, an argument can still replace a field that has one.
      if (named.length > 0 && (named.some(([, comment]) => comment) || ts.isCallExpression(node.parent))) {
        edits.push([node.getStart(file), `globalThis.${KEEP}(`], [node.end, `, ${JSON.stringify(Object.fromEntries(named.map(([name, comment]) => [name, comment ?? null])))})`])
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  // From the end, so that no edit moves another one.
  return edits.sort(([a], [b]) => b - a).reduce((code, [at, added]) => code.slice(0, at) + added + code.slice(at), text)
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
plugin({
  name: 'hidden-schemas',
  setup(build) {
    // The code of the repository, and not the one of a library.
    build.onLoad({ filter: new RegExp(`^${escape(realpathSync(root))}/(?!.*node_modules/).*\\.[cm]?[jt]s$`) }, ({ path }) => {
      const source = readFileSync(path, 'utf-8')
      const names = [...(wanted.get(path) ?? [])].map((name) => `${name} as ${PREFIX}${name}`)
      return {
        contents: `${/from ['"]zod(\/[\w/]+)?['"]/.test(source) ? withComments(path, source) : source}\n${names.length > 0 ? `export { ${names.join(', ')} }\n` : ''}`,
        loader: /\.[cm]?ts$/.test(path) ? 'ts' : 'js',
      }
    })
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

/** The first field with this name, without entering other fields: its schema, and the object that has it. */
function found(schema, name) {
  let level = [schema]
  for (let depth = 0; level.length > 0 && depth < 12; depth++) {
    for (const item of level) {
      // A group of fields that several schemas share is a plain object.
      const shape = defOf(item)?.shape ?? (Object.getPrototypeOf(item) === Object.prototype ? item : undefined)
      if (shape && Object.hasOwn(shape, name)) return { schema: shape[name], comment: shape[commentOf(name)] }
    }
    level = level.flatMap(inside)
  }
  return undefined
}

const field = (schema, name) => found(schema, name)?.schema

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

/** What the schema says comes before the comment above it. */
function facts(schema, comment) {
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
  if (found.description) found.own = true
  found.description ??= comment?.description
  if (comment?.deprecated !== undefined) found.deprecated = comment.deprecated
  return found
}

const modules = new Map()
const answers = []
for (const { module, variable, steps } of questions) {
  if (!modules.has(module)) {
    modules.set(module, await import(module).catch((error) => ({ failed: String(error?.message ?? error) })))
  }
  let schema = modules.get(module)[`${PREFIX}${variable}`]
  let comment
  steps.forEach((step, index) => {
    if (!schema) return
    if (typeof step === 'number') schema = at(schema, step, steps.slice(index + 1).find((next) => typeof next === 'string'))
    else ({ schema, comment } = found(schema, step) ?? {})
  })
  answers.push(schema === undefined || schema === null ? null : defOf(schema) ? facts(schema, comment) : false)
}
const failed = [...modules].flatMap(([module, { failed: message }]) => (message ? [{ module, message }] : []))
writeFileSync(output, JSON.stringify({ answers, failed }))
process.exit(0)
