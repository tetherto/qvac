import test from 'brittle'
import * as seeding from '@/browser/seeding'
import * as removal from '@/browser/seeding-removal'
import { SeedingNotSupportedError } from '@/errors/index'

test('the browser build swaps in the seeding modules without the swarm and store', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(pkg.browser['./dist/seeding/manager.js'], './dist/browser/seeding.js')
  t.is(pkg.browser['./dist/seeding/removal.js'], './dist/browser/seeding-removal.js')
})

test('browser seeding calls are refused with a typed error, and startup opens nothing', async (t) => {
  seeding.startSeeding()
  await seeding.closeSeeding()
  const calls: Array<[string, () => unknown]> = [
    ['seedModel', () => seeding.seedModel({ modelSrc: 'https://example.com/model.gguf' })],
    ['stopSeeding', () => seeding.stopSeeding({ all: true })],
    ['getSeedingStatus', async () => seeding.getSeedingStatus()]
  ]
  for (const [name, call] of calls) {
    const error = await Promise.resolve()
      .then(call)
      .then(
        () => undefined,
        (caught: unknown) => caught
      )
    t.ok(error instanceof SeedingNotSupportedError, `${name} is refused`)
  }
})

test('a model removed in the browser has no seeding to stop', async (t) => {
  await removal.releaseSeedsOfUnit('app', '/models', 'model.gguf')
  await removal.releaseSeedsOfFile('/models/model.gguf')
  removal.setSeedRemovalListener(null)
  t.pass()
})
