/**
 * Writes the tree of commands of a command line, without running it: the entry
 * is loaded with a `parse` that keeps the program and does nothing else.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const [input, output] = process.argv.slice(2)
const { file } = JSON.parse(readFileSync(input, 'utf-8'))

const { Command } = createRequire(file)('commander')
let program
Command.prototype.parse = function () {
  program ??= this
  return this
}
Command.prototype.parseAsync = async function () {
  program ??= this
  return this
}

const option = (item) => ({
  name: item.long ?? item.short,
  flags: item.flags,
  description: item.description,
  takesValue: item.required || item.optional,
  variadic: item.variadic || Array.isArray(item.defaultValue),
  mandatory: item.mandatory,
  choices: item.argChoices,
  // A flag that turns something off has `true` as its default, which says nothing.
  default: item.negate ? undefined : item.defaultValue,
})
const argument = (item) => ({
  name: item.name(),
  description: item.description,
  required: item.required,
  variadic: item.variadic,
  choices: item.argChoices,
  default: item.defaultValue,
})
const command = (item, parents) => ({
  path: [...parents, item.name()],
  description: item.description(),
  isDefault: item.parent?._defaultCommandName === item.name(),
  runs: Boolean(item._actionHandler),
  arguments: item.registeredArguments.map(argument),
  options: item.options.filter(({ hidden, long }) => !hidden && long !== '--version').map(option),
  commands: item.commands.filter(({ _hidden }) => !_hidden).map((child) => command(child, [...parents, item.name()])),
})

await import(pathToFileURL(file).href)
writeFileSync(output, JSON.stringify(program ? command(program, []) : null))
process.exit(0)
