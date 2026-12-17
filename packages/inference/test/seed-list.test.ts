import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'
import {
  getSeedDir,
  markSeedsRemoving,
  readSeedList,
  updateSeedList,
  type SeedRecord
} from '@/seeding/seed-list'
import { tryTakeSeedOwnership } from '@/seeding/seed-owner'
import { appFolderName, getAppDir, getAppName } from '@/runtime/app-storage'
import { useTempHome } from './fixtures/app-home'

function record(id: string, extra: Partial<SeedRecord> = {}): SeedRecord {
  return {
    id,
    kind: 'dedicated',
    modelSrc: `/models/${id}.gguf`,
    createdAt: '2026-01-01T00:00:00.000Z',
    name: id,
    ...extra
  }
}

test('seed list: lives in the app folder, outside its run folders', (t) => {
  useTempHome(t)
  t.is(getSeedDir(), path.join(getAppDir(), 'seed'))
  t.is(getSeedDir('other'), path.join(getAppDir('other'), 'seed'))
  t.alike(readSeedList(), [], 'an app that never seeded has an empty list')
  t.absent(fs.existsSync(getSeedDir()), 'reading creates nothing')
})

test('seed list: changes are written whole and read back', (t) => {
  useTempHome(t)
  const seedDir = getSeedDir()
  updateSeedList(seedDir, (records) => [...records, record('a'), record('b')])
  updateSeedList(seedDir, (records) => records.filter((entry) => entry.id !== 'a'))
  t.alike(
    readSeedList(seedDir).map((entry) => entry.id),
    ['b']
  )
  t.alike(
    (fs.readdirSync(seedDir) as string[]).filter((name) => name.endsWith('.tmp')),
    [],
    'no temporary file is left'
  )
})

test('seed list: an unreadable list reads as empty and is replaced by the next change', (t) => {
  useTempHome(t)
  const seedDir = getSeedDir()
  fs.mkdirSync(seedDir, { recursive: true })
  fs.writeFileSync(path.join(seedDir, 'seeds.json'), '{ not json')
  t.alike(readSeedList(seedDir), [])
  fs.writeFileSync(
    path.join(seedDir, 'seeds.json'),
    JSON.stringify({ seeds: [{ id: 1 }, record('ok')] })
  )
  t.alike(
    readSeedList(seedDir).map((entry) => entry.id),
    ['ok'],
    'entries that are not seed records are dropped'
  )
})

test('seed list: a removal marks only the matching models of the named app', (t) => {
  useTempHome(t)
  const mine = appFolderName(getAppName())
  updateSeedList(getSeedDir(mine), () => [
    record('a', { modelsDir: '/models', units: ['a.gguf'] }),
    record('b', { modelsDir: '/models', units: ['b.gguf'] })
  ])
  updateSeedList(getSeedDir('other'), () => [
    record('a', { modelsDir: '/models', units: ['a.gguf'] })
  ])

  t.is(
    markSeedsRemoving('other', (entry) => entry.units?.includes('a.gguf') === true),
    1
  )
  t.absent(
    readSeedList(getSeedDir(mine)).some((entry) => entry.removing),
    "another app's removal leaves this app's list alone"
  )
  t.is(
    markSeedsRemoving('other', () => true),
    0,
    'a model already marked is not counted again'
  )
  t.is(
    markSeedsRemoving(mine, (entry) => entry.units?.includes('b.gguf') === true),
    1
  )
  t.alike(
    readSeedList(getSeedDir(mine)).map((entry) => [entry.id, entry.removing === true]),
    [
      ['a', false],
      ['b', true]
    ]
  )
})

test('seed ownership: one holder at a time, freed on release', (t) => {
  useTempHome(t)
  const seedDir = getSeedDir()
  const first = tryTakeSeedOwnership(seedDir)
  t.ok(first.owned)
  const second = tryTakeSeedOwnership(seedDir)
  t.absent(second.owned, 'a second attempt is refused at once')
  if (!second.owned) t.is(second.ownerPid, Bare.pid, 'and names the owner')
  if (first.owned) {
    first.ownership.release()
    first.ownership.release()
  }
  const third = tryTakeSeedOwnership(seedDir)
  t.ok(third.owned, 'the next attempt takes over')
  if (third.owned) third.ownership.release()
})
