import test from 'brittle'
import { nativeResourceCollectorDependencies } from '@/browser/resources'
import { createSystemResourceCollector } from '@/resources/collector'

test('browser resources: CPU and GPU have no module, process memory is not exposed', (t) => {
  const collector = createSystemResourceCollector(nativeResourceCollectorDependencies)

  const capabilities = collector.getCapabilities()
  const sample = collector.sample()

  t.alike(capabilities.cpu, { status: 'failed', reason: 'CPU collector module is unavailable' })
  t.alike(capabilities.gpus, { status: 'failed', reason: 'GPU collector module is unavailable' })
  t.is(sample.memory.processUsedBytes.status, 'unavailable')
  t.is(sample.memory.processAvailableBytes.status, 'unavailable')
})
