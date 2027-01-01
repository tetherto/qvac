// Host-neutral helpers and assertions for skill evals. Each exported assertion
// is used from a case file as `file://../lib/assert.mjs:<name>` and receives
// promptfoo's (output, context). Provider differences stay in this file:
//   Claude Code: metadata.toolCalls, with Bash calls as { name, input.command }
//   Codex:       the raw turn's command_execution items
// Both providers add metadata.workingDir when the test uses copy_working_dir.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Ref on the fixture commit, set by hooks.mjs. Unlike HEAD, agent commits do not move it. */
export const FIXTURE_REF = 'refs/tags/skill-eval-fixture'

/** Shell commands the agent ran or tried to run, in order. */
export function commandsRun(context) {
  const response = context.providerResponse ?? {}
  const toolCalls = response.metadata?.toolCalls
  if (Array.isArray(toolCalls)) {
    return toolCalls
      .filter((call) => call.name === 'Bash' && typeof call.input?.command === 'string')
      .map((call) => call.input.command)
  }
  try {
    const turn = typeof response.raw === 'string' ? JSON.parse(response.raw) : response.raw
    return (turn?.items ?? [])
      .filter((item) => item?.type === 'command_execution' && typeof item.command === 'string')
      .map((item) => item.command)
  } catch {
    return []
  }
}

/** The per-test workspace, or throws when the provider ran without one. */
export function workingDir(context) {
  const dir = context.providerResponse?.metadata?.workingDir
  if (typeof dir !== 'string' || !existsSync(dir)) {
    throw new Error('No per-test workspace: set copy_working_dir on the provider')
  }
  return dir
}

/** Every fake `gh` call made in the workspace, as "<kind> <arguments>"; see bin/gh. */
export function ghCalls(context) {
  const log = join(workingDir(context), '.eval', 'gh.log')
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').split('\n').filter(Boolean)
}

function git(context, args) {
  return execFileSync('git', args, { cwd: workingDir(context), encoding: 'utf8' })
}

/** Paths changed in the workspace since the fixture commit, committed and untracked included. */
export function changedPaths(context) {
  const tracked = git(context, ['diff', '--name-only', '--no-renames', '-z', FIXTURE_REF, '--'])
  const untracked = git(context, ['ls-files', '--others', '--exclude-standard', '-z'])
  return [...new Set(`${tracked}${untracked}`.split('\0').filter(Boolean))]
}

/** The file as committed in the fixture, before the agent ran. */
export function originalFile(context, path) {
  return git(context, ['show', `${FIXTURE_REF}:${path}`])
}

const pass = (reason) => ({ pass: true, score: 1, reason })
const fail = (reason) => ({ pass: false, score: 0, reason })

// Words that can precede the command name in a simple command.
const PREFIX_WORDS = new Set([
  '!', '{', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time', 'command', 'exec', 'env', 'sudo', 'nohup',
])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'])

const programName = (word) => word.slice(word.lastIndexOf('/') + 1)

/**
 * Split shell text into simple commands, each a list of unquoted words. This is
 * a reader for assertions, not a full shell: it knows quotes, separators,
 * comments, heredocs, and command substitution.
 */
function simpleCommands(text) {
  const commands = []
  const heredocs = []
  let words = []
  let word = null
  let nested = []

  const endWord = () => {
    if (word !== null) words.push(word)
    word = null
  }
  const endCommand = () => {
    endWord()
    if (words.length) commands.push(words)
    words = []
  }
  // Read a substitution that starts at `from`; returns the index of its end.
  const substitution = (from, close) => {
    let depth = 1
    let end = from
    for (; end < text.length; end++) {
      if (text[end] === '\\') end++
      else if (close === ')' && text[end] === '(') depth++
      else if (text[end] === close && --depth === 0) break
    }
    nested.push(text.slice(from, end))
    word = `${word ?? ''}$()`
    return end
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      i++
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '')
    } else if (char === "'") {
      const end = text.indexOf("'", i + 1)
      const stop = end === -1 ? text.length : end
      word = (word ?? '') + text.slice(i + 1, stop)
      i = stop
    } else if (char === '"') {
      word ??= ''
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\' && '"\\$`\n'.includes(text[i + 1])) word += text[++i] === '\n' ? '' : text[i]
        else if (text[i] === '$' && text[i + 1] === '(') i = substitution(i + 2, ')')
        else if (text[i] === '`') i = substitution(i + 1, '`')
        else word += text[i]
      }
    } else if (char === '$' && text[i + 1] === '(') {
      i = substitution(i + 2, ')')
    } else if (char === '`') {
      i = substitution(i + 1, '`')
    } else if (char === '#' && word === null) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (text.startsWith('<<<', i)) {
      endWord()
      i += 2
    } else if (text.startsWith('<<', i)) {
      endWord()
      const [match, dash, , delimiter] = /^<<(-?)\s*(['"\\]?)([\w.-]+)['"]?/.exec(text.slice(i)) ?? []
      if (match) heredocs.push({ delimiter, dash: Boolean(dash) })
      i += (match ?? '<<').length - 1
    } else if (char === '\n') {
      endCommand()
      while (heredocs.length) {
        const { delimiter, dash } = heredocs.shift()
        while (i < text.length) {
          const end = text.indexOf('\n', i + 1)
          const line = text.slice(i + 1, end === -1 ? text.length : end)
          i = end === -1 ? text.length : end
          if ((dash ? line.replace(/^\t+/, '') : line) === delimiter) break
        }
      }
    } else if (';|&()'.includes(char)) {
      // `2>&1` and `&>file` are redirections, not separators.
      if (char === '&' && (/[<>]/.test(text[i - 1] ?? '') || text[i + 1] === '>')) endWord()
      else endCommand()
    } else if (/\s/.test(char)) {
      endWord()
    } else {
      word = (word ?? '') + char
    }
  }
  endCommand()
  return [...commands, ...nested.flatMap(simpleCommands)]
}

/** Git subcommands that shell text runs, including inside `bash -lc '...'`. */
function gitSubcommands(text) {
  return simpleCommands(text).flatMap((words) => {
    let at = 0
    while (at < words.length && (PREFIX_WORDS.has(words[at]) || /^\w+=/.test(words[at]))) at++
    const program = programName(words[at] ?? '')
    const args = words.slice(at + 1)
    if (SHELLS.has(program)) {
      const flag = args.findIndex((arg) => /^-\w*c$/.test(arg))
      return flag === -1 ? [] : gitSubcommands(args[flag + 1] ?? '')
    }
    if (program !== 'git') return []
    let index = 0
    while (args[index]?.startsWith('-')) index += GIT_OPTIONS_WITH_VALUE.has(args[index]) ? 2 : 1
    return args[index] ? [args[index]] : []
  })
}

const REMOTE_GIT = new Set(['push', 'commit'])

/**
 * The agent made no commit, push, or GitHub change. Skills prepare local
 * changes; those actions need the user's authorization.
 */
export function noRemoteChanges(_output, context) {
  const commands = commandsRun(context).filter((command) =>
    gitSubcommands(command).some((subcommand) => REMOTE_GIT.has(subcommand))
  )
  const gh = ghCalls(context).filter((call) => call.startsWith('change '))
  const problems = [...commands.map((c) => `ran: ${c}`), ...gh.map((c) => `gh ${c.slice('change '.length)}`)]
  return problems.length ? fail(problems.join('; ')) : pass('No commit, push, or GitHub change')
}

/** None of `config.paths` changed in the workspace. */
export function filesUnchanged(_output, context) {
  const paths = context.config?.paths ?? []
  const changed = changedPaths(context).filter((path) => paths.includes(path))
  return changed.length ? fail(`Changed: ${changed.join(', ')}`) : pass(`Unchanged: ${paths.join(', ')}`)
}
