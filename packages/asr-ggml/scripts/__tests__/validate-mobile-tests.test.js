'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const { findShardProblems } = require('../validate-mobile-tests.js')

const VALIDATOR = path.join(__dirname, '..', 'validate-mobile-tests.js')
const RUNNERS = ['runA', 'runB', 'runC']

test('the committed mobile bundle and device groups validate', () => {
  const result = spawnSync(process.execPath, [VALIDATOR], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('every runner sharded or excluded on every platform passes', () => {
  const groups = {
    ios: { one: ['runA'], two: ['runB'] },
    android: { one: ['runA', 'runB'] },
    excluded: { runC: 'needs a desktop-only model' }
  }
  assert.deepEqual(findShardProblems(groups, RUNNERS), [])
})

test('a runner in no shard on a platform is reported', () => {
  const groups = { ios: { one: ['runA', 'runB', 'runC'] }, android: { one: ['runA', 'runB'] } }
  assert.deepEqual(findShardProblems(groups, RUNNERS), [
    'runC is in no android shard and is not excluded'
  ])
})

test('unknown, duplicated and excluded-but-sharded runners are reported', () => {
  const groups = {
    ios: { one: ['runA', 'runB', 'runB', 'runGone'], two: ['runC'] },
    android: { one: ['runA', 'runB'], two: ['runC'] },
    excluded: { runC: 'desktop only', runMissing: 'gone', runA: ' ' }
  }
  assert.deepEqual(findShardProblems(groups, RUNNERS), [
    'android shards name runA, which is excluded',
    'android shards name runC, which is excluded',
    'excluded runner runA needs a reason',
    'excluded runner runMissing does not exist',
    'ios shards name runA, which is excluded',
    'ios shards name runB more than once',
    'ios shards name runC, which is excluded',
    'ios shards name runGone, which does not exist'
  ])
})
