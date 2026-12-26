'use strict'

const fs = require('fs')
const path = require('path')

const MOBILE_TEST_DIR = path.posix.join('test', 'mobile')
const MOBILE_ENTRY_EXTENSION = '.cjs'
const INTEGRATION_ENTRY_FILE = 'integration.auto.cjs'
const BUNDLED_BACKEND_FILE = 'backend/backend.cjs'
const RELATIVE_SPECIFIER_PREFIX = '.'
const INLINED_SIBLING_PATTERN = /^\.\/([\w-]+)(\.cjs)?$/
const STATIC_IMPORT_PATTERN = /\b(?:require|import)\s*\(\s*(['"])([^'"]+)\1\s*\)/g
const INTEGRATION_MODULE_PATTERN = /\brunIntegrationModule\s*\(\s*(['"])([^'"]+)\1/g
// Packages with no mobile native addon. bare-pack bundles every module a
// string-literal require names, and bare-link then fails the mobile build with
// ADDON_NOT_FOUND, even when the code only runs on desktop.
const DESKTOP_ONLY_PACKAGES = ['@qvac/asr-ggml']
const RELATIVE_RESOLVE_SUFFIXES = ['', '.js', '.cjs', '/index.js']

function listMobileEntryFiles(mobileDir) {
  return fs
    .readdirSync(mobileDir)
    .filter((file) => file.endsWith(MOBILE_ENTRY_EXTENSION))
    .sort()
}

function collectSpecifiers(content, pattern) {
  return Array.from(content.matchAll(pattern), (match) => match[2])
}

function isRelativeSpecifier(specifier) {
  return specifier.startsWith(RELATIVE_SPECIFIER_PREFIX)
}

function isFile(candidate) {
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile()
}

function isExistingInlinedSibling(specifier, mobileDir) {
  const sibling = specifier.match(INLINED_SIBLING_PATTERN)
  return sibling !== null && isFile(path.join(mobileDir, sibling[1] + MOBILE_ENTRY_EXTENSION))
}

function describeUnresolvedImport(file, specifier) {
  return `${MOBILE_TEST_DIR}/${file} imports '${specifier}', which does not resolve once the mobile test framework inlines ${MOBILE_TEST_DIR}/*${MOBILE_ENTRY_EXTENSION} into ${BUNDLED_BACKEND_FILE}; only './<sibling>${MOBILE_ENTRY_EXTENSION}' requires of existing ${MOBILE_TEST_DIR} files survive`
}

function describeMissingIntegrationModule(specifier) {
  return `${MOBILE_TEST_DIR}/${INTEGRATION_ENTRY_FILE} runs '${specifier}', which does not exist`
}

function findUnresolvedImportsInFile(file, mobileDir) {
  const content = fs.readFileSync(path.join(mobileDir, file), 'utf8')
  return collectSpecifiers(content, STATIC_IMPORT_PATTERN)
    .filter(isRelativeSpecifier)
    .filter((specifier) => !isExistingInlinedSibling(specifier, mobileDir))
    .map((specifier) => describeUnresolvedImport(file, specifier))
}

function findUnresolvedImports(mobileDir) {
  return listMobileEntryFiles(mobileDir).flatMap((file) =>
    findUnresolvedImportsInFile(file, mobileDir)
  )
}

function findMissingIntegrationModules(mobileDir) {
  const entryPath = path.join(mobileDir, INTEGRATION_ENTRY_FILE)
  if (!isFile(entryPath)) return []
  return collectSpecifiers(fs.readFileSync(entryPath, 'utf8'), INTEGRATION_MODULE_PATTERN)
    .filter((specifier) => !isFile(path.resolve(mobileDir, specifier)))
    .map(describeMissingIntegrationModule)
}

function isDesktopOnlyPackage(specifier) {
  return DESKTOP_ONLY_PACKAGES.some((name) => specifier === name || specifier.startsWith(name + '/'))
}

function resolveRelativeModule(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier)
  return RELATIVE_RESOLVE_SUFFIXES.map((suffix) => base + suffix).find(isFile) || null
}

function mobileBundleRoots(mobileDir) {
  const entries = listMobileEntryFiles(mobileDir).map((file) => path.join(mobileDir, file))
  const entryPath = path.join(mobileDir, INTEGRATION_ENTRY_FILE)
  const modules = isFile(entryPath)
    ? collectSpecifiers(fs.readFileSync(entryPath, 'utf8'), INTEGRATION_MODULE_PATTERN)
        .map((specifier) => path.resolve(mobileDir, specifier))
        .filter(isFile)
    : []
  return entries.concat(modules)
}

function describeDesktopOnlyImport(packageRoot, file, specifier) {
  const relative = path.relative(packageRoot, file).split(path.sep).join('/')
  return `${relative} requires '${specifier}', which is in the mobile bundle but has no mobile addon, so bare-link fails the mobile build with ADDON_NOT_FOUND; load it through a computed specifier on desktop only`
}

// Walks the modules the mobile bundle reaches through relative requires.
function findDesktopOnlyImports(packageRoot, mobileDir) {
  const pending = mobileBundleRoots(mobileDir)
  const seen = new Set()
  const problems = []
  while (pending.length > 0) {
    const file = pending.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const specifier of collectSpecifiers(fs.readFileSync(file, 'utf8'), STATIC_IMPORT_PATTERN)) {
      if (isDesktopOnlyPackage(specifier)) {
        problems.push(describeDesktopOnlyImport(packageRoot, file, specifier))
      } else if (isRelativeSpecifier(specifier)) {
        const resolved = resolveRelativeModule(file, specifier)
        if (resolved && !path.relative(packageRoot, resolved).startsWith('..')) pending.push(resolved)
      }
    }
  }
  return problems.sort()
}

function findMobileBundleImportProblems(packageRoot) {
  const mobileDir = path.join(packageRoot, MOBILE_TEST_DIR)
  return findUnresolvedImports(mobileDir)
    .concat(findMissingIntegrationModules(mobileDir))
    .concat(findDesktopOnlyImports(packageRoot, mobileDir))
}

module.exports = { findMobileBundleImportProblems }
