import { describe, expect, it } from 'vitest'
import { leavesBuild } from '../src/lib/build-scope'
import { collectionBarTabs } from '../src/lib/custom-tree'

const versionedPaths = ['/sdk', '/cli']
const all = { scope: '', versionedPaths }
const shell = { scope: 'shell', versionedPaths }
const object = { scope: '/sdk/v0.24', versionedPaths }

describe('a link that leaves the build', () => {
  it('stays within an object for its own line, and leaves it for anything else', () => {
    expect(leavesBuild('/sdk/v0.24/quickstart/', object)).toBe(false)
    expect(leavesBuild('/sdk/v0.24/', object)).toBe(false)
    expect(leavesBuild('/sdk/v0.25/quickstart/', object)).toBe(true)
    expect(leavesBuild('/cli/v0.21/', object)).toBe(true)
    expect(leavesBuild('/ecosystem/addons/', object)).toBe(true)
  })

  it('stays within the shell for unversioned pages and preview lines', () => {
    expect(leavesBuild('/ecosystem/addons/', shell)).toBe(false)
    expect(leavesBuild('/sdk/preview/quickstart/', shell)).toBe(false)
    expect(leavesBuild('/sdk/v0.24/', shell)).toBe(true)
  })

  it('always leaves for an alias, which no build serves as a page', () => {
    for (const scope of [all, shell, object]) {
      expect(leavesBuild('/sdk/latest/', scope)).toBe(true)
      expect(leavesBuild('/sdk/quickstart/', scope)).toBe(true)
      expect(leavesBuild('/sdk', scope)).toBe(true)
    }
  })

  it('stays everywhere in a build of every line, except for aliases', () => {
    expect(leavesBuild('/sdk/v0.25/quickstart/#install', all)).toBe(false)
    expect(leavesBuild('/ecosystem/', all)).toBe(false)
  })

  it('leaves relative, external and hash-only links to the framework', () => {
    for (const href of ['#install', 'https://example.com/', '//example.com/x', 'quickstart/']) {
      expect(leavesBuild(href, object)).toBe(false)
    }
  })
})

describe('the collection bar', () => {
  it("links a versioned collection's latest alias and is active on its pages", () => {
    const tabs = collectionBarTabs(['/sdk/v0.25', '/sdk/v0.25/quickstart', '/ecosystem'])
    const sdk = tabs.find((tab) => tab.title === 'SDK')!
    expect(sdk.url).toBe('/sdk/latest/')
    expect('urls' in sdk && [...sdk.urls]).toEqual(['/sdk/v0.25', '/sdk/v0.25/quickstart'])
    expect(tabs.find((tab) => tab.url === '/ecosystem')).toBeDefined()
  })
})
