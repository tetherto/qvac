/** Reads a command line written with Commander: its commands, arguments and options. */
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { ask } from '../child'
import { symbolId } from '../ids'
import { primitive, union, type Param, type SurfaceSymbol, type TypeNode } from '../ir'
import { packageOf } from '../entries'
import { checkDependencies } from '../workspace'
import { deprecation, SurfaceError, target, type Input, type Output } from './adapter'

interface Value {
  name: string
  description?: string
  variadic?: boolean
  choices?: string[]
  default?: unknown
}

interface Command {
  path: string[]
  description: string
  isDefault: boolean
  runs: boolean
  arguments: (Value & { required: boolean })[]
  options: (Value & { flags: string; takesValue: boolean; mandatory: boolean })[]
  commands: Command[]
}

/** The facts that an argument and an option share. */
function value(item: Value, type: TypeNode): Pick<Param, 'type' | 'default' | 'description'> {
  const own: TypeNode = item.choices ? union(item.choices.map((choice) => ({ kind: 'literal', value: choice }))) : type
  const empty = item.default === undefined || (Array.isArray(item.default) && item.default.length === 0)
  return {
    type: item.variadic ? { kind: 'array', items: own } : own,
    ...(!empty && { default: typeof item.default === 'string' ? item.default : JSON.stringify(item.default) }),
    ...(item.description && { description: item.description }),
  }
}

export function commander({ root, entry, prefix }: Input): Output {
  const { file } = target(entry.entry)
  const full = path.join(root, file)
  if (!existsSync(full)) throw new SurfaceError(`${file} does not exist`)
  const folder = packageOf(root, file)
  checkDependencies(root, folder)
  const program = ask<Command | null>({ script: 'commander-read.mjs', cwd: path.join(root, folder), input: { file: full }, what: `the commands of ${file}` })
  if (!program) throw new SurfaceError(`${file} does not start a command line of Commander`)

  const symbols: SurfaceSymbol[] = []
  const visit = (command: Command): string => {
    // The name of the program changes when another one runs it, so an id does not have it.
    const name = command.path.slice(1).join(' ') || command.path[0]
    const id = symbolId(prefix, 'command', name)
    const members = command.commands.map(visit)
    const params: Param[] = [
      ...command.arguments.map((item): Param => ({ name: item.name, optional: !item.required, in: 'argument', ...value(item, primitive('string')) })),
      ...command.options.map(
        (item): Param => ({
          name: item.name.replace(/^-+/, ''),
          optional: !item.mandatory,
          in: 'option',
          flags: item.flags,
          ...value(item, primitive(item.takesValue ? 'string' : 'boolean')),
        }),
      ),
    ]
    symbols.push({
      id,
      kind: 'command',
      name,
      exported: true,
      call: command.path.join(' '),
      ...(command.description && { description: command.description }),
      // Commander has no mark for a command that is deprecated, so its text says it.
      ...(/^deprecated\b/i.test(command.description) && { deprecated: deprecation(command.description) }),
      ...(command.isDefault && { isDefault: true }),
      signatures: [{ params, returns: primitive('void') }],
      ...(members.length > 0 && { members }),
    })
    return id
  }
  if (program.runs || program.commands.length === 0) visit(program)
  else program.commands.forEach(visit)
  return { symbols, notes: [], files: [file] }
}
