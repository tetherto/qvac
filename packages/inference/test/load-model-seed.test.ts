import test from 'brittle'
import { QVACRegistryClient } from '@qvac/registry-client'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { SeedingNotSupportedError } from '@/errors/index'
import { SMOLLM2_360M_INST_Q8 } from '@/models/registry/models'
import { useTempHome } from './fixtures/app-home'

// `seed` is Hyperdrive-only. Every other source must be refused before any download,
// registry models included: their branch used to return before the seed check, so the
// flag was silently ignored.

function failRegistryOpen(t: { teardown(fn: () => void): void }): { opens: () => number } {
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['_open']
  let opens = 0
  proto['_open'] = async function () {
    opens++
    throw new Error('the registry must not be opened')
  }
  t.teardown(() => {
    proto['_open'] = original
  })
  return { opens: () => opens }
}

test('seed: a registry constant is refused before the registry is opened', async (t) => {
  useTempHome(t)
  const registry = failRegistryOpen(t)

  await t.exception(
    () => resolveModelPath(SMOLLM2_360M_INST_Q8, undefined, true),
    SeedingNotSupportedError
  )
  t.is(registry.opens(), 0)
})

test('seed: a registry:// string is refused, fallbackSrc or not', async (t) => {
  useTempHome(t)
  const registry = failRegistryOpen(t)

  await t.exception(
    () => resolveModelPath(SMOLLM2_360M_INST_Q8.src, undefined, true),
    SeedingNotSupportedError
  )
  await t.exception(
    () =>
      resolveModelPath(
        SMOLLM2_360M_INST_Q8,
        undefined,
        true,
        undefined,
        undefined,
        'https://example.com/model.gguf'
      ),
    SeedingNotSupportedError
  )
  t.is(registry.opens(), 0)
})

test('seed: HTTP and local sources are refused as before', async (t) => {
  useTempHome(t)

  await t.exception(
    () => resolveModelPath('https://example.com/model.gguf', undefined, true),
    SeedingNotSupportedError
  )
  await t.exception(
    () => resolveModelPath('/tmp/model.gguf', undefined, true),
    SeedingNotSupportedError
  )
})
