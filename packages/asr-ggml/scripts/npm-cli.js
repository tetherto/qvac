'use strict'

// Runs npm without a shell. On Windows npm is an `npm.cmd` shim, and Node
// refuses to spawn a .cmd file without a shell (spawnSync fails with EINVAL
// since the CVE-2024-27980 fix), so the package scripts run npm's own CLI
// script through the Node binary that is running them instead.

const fs = require('fs')
const path = require('path')

const NPM_CLI = 'npm-cli.js'

// Where npm's CLI script can be: the one `npm run` started this process with,
// then the npm bundled next to the running Node (Windows installs keep it
// beside node.exe, POSIX installs under ../lib).
function npmCliCandidates({ env = process.env, execPath = process.execPath } = {}) {
  const nodeDir = path.dirname(execPath)
  return [
    env.npm_execpath,
    path.join(nodeDir, 'node_modules', 'npm', 'bin', NPM_CLI),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', NPM_CLI)
  ].filter((candidate) => typeof candidate === 'string' && path.basename(candidate) === NPM_CLI)
}

function resolveNpmCli({ exists = fs.existsSync, ...options } = {}) {
  return npmCliCandidates(options).find((candidate) => exists(candidate)) || null
}

// The [command, args] pair that runs `npm <args>` through spawnSync with no
// shell. Off Windows a plain `npm` on PATH is the fallback.
function npmCommand(args, options = {}) {
  const { execPath = process.execPath, platform = process.platform } = options
  const cli = resolveNpmCli(options)
  if (cli) return [execPath, [cli, ...args]]
  if (platform === 'win32') {
    throw new Error(`cannot find ${NPM_CLI} next to ${execPath}; npm.cmd needs a shell on Windows`)
  }
  return ['npm', args]
}

module.exports = { npmCliCandidates, resolveNpmCli, npmCommand }
