#!/usr/bin/env node
'use strict'

// Run with `node`, not `bare`: this script is a build-time helper that uses
// node's built-in `fs` / `path` (same convention as the sibling
// generate-mobile-integration-tests.js).  Everything inside the addon itself
// runs under `bare` and uses bare-fs / bare-path instead.

const fs = require('fs')
const path = require('path')

const repoRoot = path.resolve(__dirname, '..')
const integrationDir = path.join(repoRoot, 'test', 'integration')
const mobileAutoFile = path.join(repoRoot, 'test', 'mobile', 'integration.auto.cjs')
const testGroupsFile = path.join(repoRoot, 'test', 'mobile', 'test-groups.json')
const SHARDED_PLATFORMS = ['ios', 'android']

function getIntegrationTestFiles () {
  if (!fs.existsSync(integrationDir)) {
    throw new Error(`Integration directory not found: ${integrationDir}`)
  }

  return fs.readdirSync(integrationDir)
    .filter(f => f.endsWith('.test.js'))
    .sort()
}

function getGeneratedIntegrationRefs (content) {
  const references = new Set()
  const referencePattern = /runIntegrationModule\('\.\.\/integration\/([^']+)'(?:,\s*options)?\)/g
  let match = referencePattern.exec(content)

  while (match !== null) {
    references.add(match[1])
    match = referencePattern.exec(content)
  }

  return references
}

function setDiff (left, right) {
  return [...left].filter(item => !right.has(item)).sort()
}

function printMismatchDetails (label, items) {
  console.error(`   ${label}:`)
  items.forEach(item => console.error(`     - ${item}`))
}

function getGeneratedRunners (content) {
  return Array.from(content.matchAll(/^async function (run[A-Za-z0-9]+)\s*\(/gm), match => match[1])
}

// Every generated runner is assigned to a shard on each platform or excluded
// with a reason, so a new integration module cannot silently skip devices.
function findShardProblems (groups, runners) {
  const problems = []
  const known = new Set(runners)
  const excluded = groups.excluded || {}
  for (const [runner, reason] of Object.entries(excluded)) {
    if (!known.has(runner)) problems.push(`excluded runner ${runner} does not exist`)
    if (typeof reason !== 'string' || reason.trim() === '') {
      problems.push(`excluded runner ${runner} needs a reason`)
    }
  }
  for (const platform of SHARDED_PLATFORMS) {
    const assigned = Object.values(groups[platform] || {}).flat()
    for (const runner of assigned) {
      if (!known.has(runner)) problems.push(`${platform} shards name ${runner}, which does not exist`)
      if (runner in excluded) problems.push(`${platform} shards name ${runner}, which is excluded`)
    }
    const duplicates = assigned.filter((runner, index) => assigned.indexOf(runner) !== index)
    for (const runner of new Set(duplicates)) {
      problems.push(`${platform} shards name ${runner} more than once`)
    }
    for (const runner of runners) {
      if (!assigned.includes(runner) && !(runner in excluded)) {
        problems.push(`${runner} is in no ${platform} shard and is not excluded`)
      }
    }
  }
  return problems.sort()
}

try {
  const integrationFiles = getIntegrationTestFiles()
  if (!fs.existsSync(mobileAutoFile)) {
    console.error('Mobile integration tests not generated!')
    console.error('   Run: npm run test:mobile:generate')
    process.exit(1)
  }

  const expectedSet = new Set(integrationFiles)
  const mobileAutoContent = fs.readFileSync(mobileAutoFile, 'utf8')
  const generatedSet = getGeneratedIntegrationRefs(mobileAutoContent)

  const missingFromGenerated = setDiff(expectedSet, generatedSet)
  const staleInGenerated = setDiff(generatedSet, expectedSet)

  if (missingFromGenerated.length > 0 || staleInGenerated.length > 0) {
    console.error('Mobile integration tests are out of sync with test/integration')
    if (missingFromGenerated.length > 0) {
      printMismatchDetails('Missing from integration.auto.cjs', missingFromGenerated)
    }
    if (staleInGenerated.length > 0) {
      printMismatchDetails('Stale references in integration.auto.cjs', staleInGenerated)
    }
    console.error('   Run: npm run test:mobile:generate')
    process.exit(1)
  }

  if (integrationFiles.length === 0) {
    console.log('Mobile integration tests are up to date (no integration tests found)')
    process.exit(0)
  }

  const groups = JSON.parse(fs.readFileSync(testGroupsFile, 'utf8'))
  const shardProblems = findShardProblems(groups, getGeneratedRunners(mobileAutoContent))
  if (shardProblems.length > 0) {
    console.error('test/mobile/test-groups.json does not account for every mobile runner')
    printMismatchDetails('Problems', shardProblems)
    console.error('   Assign each runner to a shard on every platform, or list it in `excluded` with the reason.')
    process.exit(1)
  }

  console.log('Mobile integration tests are up to date')
  process.exit(0)
} catch (error) {
  console.error('Error validating mobile tests:', error.message)
  process.exit(1)
}
