// The mobile perf app: the SDK version perf/mobile/device.mjs installs, and only the perf rounds in app/. Built
// with --config perf/mobile, apart from the e2e app, so the e2e catalog never runs them.
import { readFileSync } from 'node:fs'
import e2e from '../../qvac-test.config.js'

const sdk = process.env.QVAC_PERF_MOBILE_DEPENDENCIES
const e2eDependencies = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
).dependencies

/** @type {import('@qvac/test-suite').QvacTestConfig} */
export default {
  mqtt: e2e.mqtt,
  testDir: './app',
  consumers: {
    mobile: {
      platforms: ['ios', 'android'],
      entry: './app/consumer.js',
      include: ['./app/**'],
      dependencies: {
        '@qvac/test-suite': e2eDependencies['@qvac/test-suite'],
        ...(sdk ? JSON.parse(sdk) : {})
      },
      metroConfig: '../../metro.config.js',
      qvacConfig: './qvac.config.perf.json',
      expoPlugins: [['@qvac/sdk/expo-plugin', { installMissingPrebuilds: true }]]
    }
  }
}
