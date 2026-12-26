// SDK tests configuration
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const configDir = path.dirname(fileURLToPath(import.meta.url))

/**
 * The mobile app's dependencies: this package's, plus expo-bare-kit when
 * QVAC_E2E_EXPO_BARE_KIT is 1, which makes the SDK's Expo plugin hand Bare Kit
 * to it. A map's `file:` paths are absolute, since the app is built elsewhere.
 */
function mobileDependencies() {
  if (process.env.QVAC_E2E_EXPO_BARE_KIT !== '1') return 'auto'
  const { dependencies } = JSON.parse(readFileSync(path.join(configDir, 'package.json'), 'utf8'))
  const resolved = Object.entries(dependencies).map(([name, spec]) => [
    name,
    spec.startsWith('file:') ? `file:${path.resolve(configDir, spec.slice('file:'.length))}` : spec
  ])
  return { ...Object.fromEntries(resolved), 'expo-bare-kit': '0.4.1' }
}

/**
 * The mobile app's Expo plugins. With expo-bare-kit the app also holds a second
 * Bare worker, whose addons expo-bare-kit links with the SDK worker's; the
 * SDK's own linker takes one worker. The plugin's path is absolute, since the
 * app is built elsewhere.
 */
function mobileExpoPlugins() {
  const sdk = ['@qvac/sdk/expo-plugin', { installMissingPrebuilds: true }]
  if (process.env.QVAC_E2E_EXPO_BARE_KIT !== '1') return [sdk]
  return [sdk, path.join(configDir, 'runners/js/mobile/expo/with-second-worker.cjs')]
}

/** @type {import('@qvac/test-suite').QvacTestConfig} */
export default {
  // All MQTT configuration under one object
  mqtt: {
    // Broker configuration (separate host/port)
    broker: {
      protocol: { env: 'MQTT_PROTOCOL' },
      host: { env: 'MQTT_HOST' },
      port: { env: 'MQTT_PORT' },
      path: { env: 'MQTT_PATH' }
    },

    // Authentication
    username: { env: 'MQTT_USERNAME' },
    password: { env: 'MQTT_PASSWORD' },

    // Preserve QoS 1 state across reconnects while expiring abandoned CI sessions
    sessionExpiryInterval: process.env.GITHUB_ACTIONS === 'true' ? 2 * 60 * 60 : undefined,

    // Disable certificate validation for self-signed certs (testing only)
    rejectUnauthorized: true

    // Optional: TLS certificates
    // caPath: { env: "MQTT_CA_PATH" },
    // certPath: { env: 'MQTT_CERT_PATH' },
    // keyPath: { env: 'MQTT_KEY_PATH' },
  },

  // The catalog is what every client runs; runners/ holds each client's own code.
  testDir: './dist/catalog',

  consumers: {
    shared: {
      include: ['./dist/runners/js/shared/**']
    },
    desktop: {
      platforms: ['macos'],
      entry: './dist/runners/js/desktop/consumer.js',
      include: ['./runners/js/**', './catalog/**'],
      dependencies: 'auto'
    },
    electron: {
      platforms: ['macos', 'windows', 'linux'],
      entry: './dist/runners/js/electron/consumer.js',
      appDir: '.',
      appName: 'QVACSDKElectronE2E',
      include: [
        './dist/runners/js/**',
        './dist/catalog/**',
        './fixtures/qvac.config.electron.json'
      ],
      dependencies: 'auto',
      packageManager: 'npm',
      packageScript: 'package:electron'
    },
    snap: {
      runtime: 'electron',
      entry: './app/resources/app/dist/runners/js/electron/consumer.js',
      appDir: '.',
      snapName: 'qvac-sdk-e2e',
      appCommand: 'qvac-sdk-e2e',
      artifactPath: './snap/dist/qvac-sdk-e2e.snap',
      snapConfigDir: './app/resources/app',
      packageManager: 'npm',
      packageScript: 'package:snap'
    },
    // Non-JS clients that interpret the same catalog. The framework keeps the
    // MQTT state machine and drives the client over stdin/stdout, so the
    // protocol stays implemented once. Each entry is its own run and its own
    // CI leg — runs are single-consumer by design.
    external: [
      {
        name: 'python',
        platform: 'desktop-python',
        mode: 'bridge',
        // Windows puts a venv's interpreter under `Scripts`, every other
        // platform under `bin`. Hardcoding one of them is what would keep this
        // leg on a single OS.
        interpreter:
          process.platform === 'win32'
            ? '../sdk-python/.venv/Scripts/python.exe'
            : '../sdk-python/.venv/bin/python',
        args: ['-m', 'qvac_e2e.runner'],
        cwd: './runners/python',
        // The client starts the worker bundled in the installed wheel, as a
        // `pip install` user's does.
        env: {
          QVAC_RESOURCE_PLATFORM: 'desktop-python'
        }
      },
      {
        // The Swift SDK on macOS, with the worker in-process through Bare Kit. `prepare` bundles
        // the worker and builds the client. See runners/swift/README.md.
        name: 'swift-macos',
        platform: 'swift-macos',
        mode: 'bridge',
        prepare: {
          interpreter: 'node',
          args: ['runners/swift/scripts/prepare.mjs']
        },
        interpreter: './runners/swift/macos/.build/release/qvac-e2e-bridge',
        cwd: './runners/swift/macos',
        env: {
          QVAC_RESOURCE_PLATFORM: 'desktop-macos'
        }
      },
      {
        // The Swift SDK in an iOS app on a simulator, which speaks the consumer protocol itself
        // (mqtt mode). See runners/swift/README.md.
        name: 'swift-ios',
        platform: 'swift-ios',
        mode: 'mqtt',
        prepare: {
          interpreter: 'node',
          args: ['runners/swift/scripts/ios.mjs', 'prepare']
        },
        interpreter: 'node',
        args: ['runners/swift/scripts/ios.mjs', 'run']
      },
      {
        // The same app on a connected iPhone, with the same skips and resources as the simulator.
        name: 'swift-ios-device',
        platform: 'swift-ios',
        mode: 'mqtt',
        prepare: {
          interpreter: 'node',
          args: ['runners/swift/scripts/ios.mjs', 'prepare', '--device']
        },
        interpreter: 'node',
        args: ['runners/swift/scripts/ios.mjs', 'run', '--device']
      },
      {
        // The Kotlin SDK on an Android device. An app cannot be driven over
        // stdin, so it speaks the consumer protocol itself (mqtt mode).
        // See runners/kotlin/README.md.
        name: 'kotlin-android',
        platform: 'kotlin-android',
        mode: 'mqtt',
        prepare: {
          interpreter: 'node',
          args: ['runners/kotlin/scripts/device.mjs', 'prepare']
        },
        interpreter: 'node',
        args: ['runners/kotlin/scripts/device.mjs', 'run']
      },
      {
        // The Kotlin SDK on a desktop JVM, with the worker in-process through
        // sdk-kotlin's jvm-barekit. It shares the Android app's consumer, so
        // it speaks MQTT itself too. See runners/kotlin/README.md.
        name: 'kotlin-desktop',
        platform: 'desktop-kotlin',
        mode: 'mqtt',
        // The JVM runs on this machine, so the framework samples it.
        memory: 'process',
        prepare: {
          interpreter: 'node',
          args: ['runners/kotlin/scripts/desktop.mjs', 'prepare']
        },
        interpreter: 'node',
        args: ['runners/kotlin/scripts/desktop.mjs', 'run']
      }
    ],
    mobile: {
      platforms: ['ios', 'android'],
      entry: './dist/runners/js/mobile/consumer.js',
      include: ['./dist/runners/js/**', './dist/catalog/**'],
      dependencies: mobileDependencies(),
      metroConfig: './metro.config.js',
      qvacConfig: './fixtures/qvac.config.e2e.mobile.json',
      expoPlugins: mobileExpoPlugins(),
      assets: {
        patterns: [
          './assets/audio/**/*',
          './assets/images/**/*',
          './assets/documents/**/*',
          './fixtures/**/*'
        ]
      }
    }
  }
}
