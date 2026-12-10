import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatApps, formatBytes, formatOutcome } from '@/storage/format'

const apps = [
  {
    appName: '@qvac/sdk-tools',
    folder: 'qvac+sdk-tools',
    lastRunAt: '2026-12-01T10:00:00.000Z',
    running: true,
    current: true,
    models: [{ model: 'abc_Qwen3-0.6B-Q4_0.gguf', bytes: 1536 }]
  },
  { appName: 'old-app', folder: 'old-app', running: false, current: false, models: [] }
]

describe('storage: listing', () => {
  it('shows each app with its state, last run and models', () => {
    const text = formatApps(apps)
    assert.match(
      text,
      /^@qvac\/sdk-tools \(this command, running\) — last ran 2026-12-01T10:00:00.000Z — 1 model, 1.5 KB$/m
    )
    assert.match(text, /^ +1.5 KB {2}abc_Qwen3-0.6B-Q4_0.gguf$/m)
    assert.match(text, /^old-app — 0 models, 0 B$/m)
  })

  it("names a model's custom models folder, for remove-model", () => {
    const text = formatApps([
      {
        appName: 'custom-app',
        folder: 'custom-app',
        running: false,
        current: false,
        models: [{ model: 'abc_model.gguf', bytes: 0, modelsDir: '/data/models' }]
      }
    ])
    assert.match(text, /^ +0 B {2}abc_model\.gguf {2}\(--models-dir \/data\/models\)$/m)
  })

  it('lists the models no app links after the apps', () => {
    const text = formatApps([], [{ model: 'old_model.gguf', bytes: 2048 }])
    assert.match(text, /^Not linked by any app — 1 model, 2.0 KB$/m)
    assert.match(text, /^ +2.0 KB {2}old_model\.gguf$/m)
  })

  it('says when no app keeps storage', () => {
    assert.equal(formatApps([]), 'No app keeps storage here yet.')
  })
})

describe('storage: removal outcome', () => {
  it('names what left the disk and why the rest stayed', () => {
    const text = formatOutcome({
      apps: [],
      unlinked: [],
      removed: ['abc_model.gguf'],
      partials: 2,
      skipped: [
        { appName: 'busy', reason: 'running' },
        { appName: 'me', model: 'x.gguf', reason: 'in-use' },
        { reason: 'downloading' },
        { appName: 'old', reason: 'downloading' }
      ]
    })
    assert.equal(
      text,
      [
        'Removed from disk: abc_model.gguf',
        'Removed 2 partial download(s)',
        'Skipped busy: the app is running (pass --force)',
        'Skipped me: x.gguf: the model is loaded',
        'Skipped partial downloads: a download is running',
        'Skipped old: a model is being downloaded; try again after it'
      ].join('\n')
    )
  })

  it('explains a removal that freed no disk', () => {
    assert.match(
      formatOutcome({ apps: [], unlinked: [], removed: [], partials: 0, skipped: [] }),
      /other apps still use/
    )
  })

  it('says when there were no partial downloads to remove', () => {
    assert.equal(
      formatOutcome(
        { apps: [], unlinked: [], removed: [], partials: 0, skipped: [] },
        'removePartials'
      ),
      'No partial downloads to remove.'
    )
  })
})

describe('storage: sizes', () => {
  it('formats bytes', () => {
    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(1024 * 1024 * 3.5), '3.5 MB')
  })
})
