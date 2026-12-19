import test from 'brittle'
import os from 'node:os'
import path from 'node:path'
import { resolveHomeDirectory } from '@/client/config-loader/resolve-config.node'
import { validateConfig } from '@/client/config-loader/config-utils'

const ENV_KEYS = ['QVAC_HOME_DIR', 'SNAP_USER_COMMON'] as const

function withEnv(
  t: { teardown: (fn: () => void) => void },
  values: Partial<Record<(typeof ENV_KEYS)[number], string>>
) {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const)
  t.teardown(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  for (const key of ENV_KEYS) {
    const value = values[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

// An absolute path on whichever platform runs the test.
const abs = (name: string) => (process.platform === 'win32' ? `C:\\qvac\\${name}` : `/qvac/${name}`)

function failure(fn: () => unknown): { name?: string; message?: string } | null {
  try {
    fn()
    return null
  } catch (error) {
    return error as { name?: string; message?: string }
  }
}

test('homeDirectory in the config wins over QVAC_HOME_DIR', function (t) {
  withEnv(t, { QVAC_HOME_DIR: abs('env'), SNAP_USER_COMMON: abs('snap') })
  t.is(resolveHomeDirectory({ homeDirectory: abs('config') }), abs('config'))
})

test('QVAC_HOME_DIR wins over SNAP_USER_COMMON and the user home', function (t) {
  withEnv(t, { QVAC_HOME_DIR: abs('env'), SNAP_USER_COMMON: abs('snap') })
  t.is(resolveHomeDirectory({}), abs('env'))
  t.is(resolveHomeDirectory(undefined), abs('env'))
})

test('unset keeps SNAP_USER_COMMON, then the user home', function (t) {
  withEnv(t, { SNAP_USER_COMMON: abs('snap') })
  t.is(resolveHomeDirectory(undefined), abs('snap'))

  delete process.env['SNAP_USER_COMMON']
  t.is(resolveHomeDirectory(undefined), os.homedir())
})

test('an empty QVAC_HOME_DIR counts as unset', function (t) {
  withEnv(t, { QVAC_HOME_DIR: '', SNAP_USER_COMMON: abs('snap') })
  t.is(resolveHomeDirectory(undefined), abs('snap'), 'not the working folder')

  delete process.env['SNAP_USER_COMMON']
  t.is(resolveHomeDirectory(undefined), os.homedir())
})

test('a relative or ~ homeDirectory is refused with CONFIG_VALIDATION_FAILED', function (t) {
  withEnv(t, {})
  for (const homeDirectory of ['qvac-home', './qvac-home', '~/qvac-home', '~']) {
    const error = failure(() => resolveHomeDirectory({ homeDirectory }))
    t.is(error?.name, 'CONFIG_VALIDATION_FAILED', homeDirectory)
    t.ok(error?.message?.includes('homeDirectory must be an absolute path'), homeDirectory)
  }
})

test('a relative QVAC_HOME_DIR is resolved against the working folder', function (t) {
  withEnv(t, { SNAP_USER_COMMON: abs('snap') })
  for (const value of ['qvac-home', './qvac-home', '../qvac-home', '~/qvac-home']) {
    process.env['QVAC_HOME_DIR'] = value
    t.is(resolveHomeDirectory(undefined), path.resolve(process.cwd(), value), value)
  }
})

test('an absolute QVAC_HOME_DIR is kept as given', function (t) {
  withEnv(t, { QVAC_HOME_DIR: abs('env') })
  t.is(resolveHomeDirectory(undefined), abs('env'))
})

test('a Windows drive path is absolute only on Windows', function (t) {
  withEnv(t, {})
  const homeDirectory = 'C:\\Users\\me\\qvac'
  if (process.platform === 'win32') {
    t.is(resolveHomeDirectory({ homeDirectory }), homeDirectory)
  } else {
    t.is(failure(() => resolveHomeDirectory({ homeDirectory }))?.name, 'CONFIG_VALIDATION_FAILED')
  }
})

test('the config schema keeps homeDirectory and refuses an empty one', function (t) {
  t.is(validateConfig({ homeDirectory: abs('config') }).homeDirectory, abs('config'))
  t.is(failure(() => validateConfig({ homeDirectory: '' }))?.name, 'CONFIG_VALIDATION_FAILED')
  t.is(failure(() => validateConfig({ homeDirectory: 42 }))?.name, 'CONFIG_VALIDATION_FAILED')
})
