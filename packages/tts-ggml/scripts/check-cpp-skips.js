#!/usr/bin/env node
'use strict'

// Fails the C++ job on a gtest skip that ci/cpp-allowed-skips.json does not
// name. ci/cpp-run.sh stages every fixture the gated tests read, so any other
// skip means a fixture went missing; without this check that test would
// count as passed.
//
//   node scripts/check-cpp-skips.js build/cpp-test-results.xml

const fs = require('fs')
const path = require('path')

const allowedSkipsFile = path.join(__dirname, '..', 'ci', 'cpp-allowed-skips.json')

function attributes(tag) {
  const values = {}
  for (const match of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) values[match[1]] = decode(match[2])
  return values
}

function decode(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x0*A;|&#10;/gi, '\n')
    .replace(/&amp;/g, '&')
}

// Each <testcase> as { name: 'Suite.Test', skipped, message }.
function testCases(xml) {
  const cases = []
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = attributes(match[1])
    const body = match[2] || ''
    const skippedTag = /<skipped\b([^>]*)/.exec(body)
    cases.push({
      name: `${attrs.classname}.${attrs.name}`,
      skipped: attrs.result === 'skipped' || skippedTag !== null,
      message: skippedTag ? attributes(skippedTag[1]).message || '' : ''
    })
  }
  return cases
}

function patternMatches(pattern, name) {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`).test(name)
}

function findSkipProblems(xml, allowed) {
  const cases = testCases(xml)
  if (cases.length === 0) return ['the results hold no test cases']
  const problems = []
  for (const [pattern, reason] of Object.entries(allowed)) {
    if (typeof reason !== 'string' || reason.trim() === '') {
      problems.push(`${pattern}: an allowed skip needs a reason`)
    }
    if (!cases.some(({ name }) => patternMatches(pattern, name))) {
      problems.push(`${pattern}: allowed to skip, but no test by that name ran`)
    }
  }
  for (const { name, skipped, message } of cases) {
    if (!skipped) continue
    if (Object.keys(allowed).some((pattern) => patternMatches(pattern, name))) continue
    problems.push(
      `${name} skipped: ${message.trim().replace(/\s*\n\s*/g, ' - ') || '(no message)'}`
    )
  }
  return problems
}

function main(argv) {
  const resultsFile = argv[0]
  if (!resultsFile) {
    console.error('usage: node scripts/check-cpp-skips.js <gtest results xml>')
    return 2
  }
  const { allowed } = JSON.parse(fs.readFileSync(allowedSkipsFile, 'utf8'))
  const problems = findSkipProblems(fs.readFileSync(resultsFile, 'utf8'), allowed)
  if (problems.length > 0) {
    console.error('C++ tests skipped without a staged fixture or an allowed reason:')
    for (const problem of problems) console.error(`  - ${problem}`)
    console.error(
      'Stage the fixture in ci/cpp-run.sh, or list the test in ci/cpp-allowed-skips.json.'
    )
    return 1
  }
  console.log('Every skipped C++ test is an allowed one.')
  return 0
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

module.exports = { testCases, patternMatches, findSkipProblems }
