import { describe, expect, it } from 'vitest'
import {
  belongsToLine,
  cacheControlOf,
  contentTypeOf,
  IMMUTABLE,
  keysFor,
  objectId,
  REVALIDATE,
  uploadPlan,
  type ObjectManifest,
} from '../scripts/lib/objects'

describe('an object id', () => {
  const inputs = { lineSource: 'abc:packages/sdk/docs/users', siteSource: 'def', latest: false }

  it('is a short digest, the same for the same inputs', () => {
    expect(objectId(inputs)).toMatch(/^[0-9a-f]{16}$/)
    expect(objectId(inputs)).toBe(objectId({ ...inputs }))
  })

  it('changes with the line, the site, and whether the line is the latest', () => {
    const base = objectId(inputs)
    expect(objectId({ ...inputs, lineSource: 'other' })).not.toBe(base)
    expect(objectId({ ...inputs, siteSource: 'other' })).not.toBe(base)
    expect(objectId({ ...inputs, latest: true })).not.toBe(base)
  })
})

describe('the keys of an object', () => {
  it('store a page as its index file and its bare path, and anything else under its own path', () => {
    expect(keysFor('sdk/v0.24/quickstart/index.html')).toEqual([
      'sdk/v0.24/quickstart/index.html',
      'sdk/v0.24/quickstart',
    ])
    expect(keysFor('sdk/v0.24/index.html')).toEqual(['sdk/v0.24/index.html', 'sdk/v0.24'])
    expect(keysFor('sdk/v0.24/quickstart.md')).toEqual(['sdk/v0.24/quickstart.md'])
  })

  it("belong to the line's own path and its root twin only", () => {
    expect(belongsToLine('sdk/v0.24/quickstart/index.html', '/sdk/v0.24')).toBe(true)
    expect(belongsToLine('sdk/v0.24.md', '/sdk/v0.24')).toBe(true)
    expect(belongsToLine('sdk/v0.25/index.html', '/sdk/v0.24')).toBe(false)
    expect(belongsToLine('index.html', '/sdk/v0.24')).toBe(false)
  })

  it('never include a path that could step out of the object', () => {
    for (const file of [
      'sdk/v0.24/../../../../outside-file',
      'sdk/v0.24/./index.html',
      'sdk/v0.24//index.html',
      '/sdk/v0.24/index.html',
      'sdk/v0.24\\..\\outside',
    ]) {
      expect(belongsToLine(file, '/sdk/v0.24')).toBe(false)
    }
  })
})

describe('the cache policy of a key', () => {
  it('keeps hashed assets for good and has everything served at a line URL revalidated', () => {
    expect(cacheControlOf('sdk/v0.24/_next/static/chunks/a.js')).toBe(IMMUTABLE)
    for (const file of ['sdk/v0.24/index.html', 'sdk/v0.24/urls.json', 'sdk/v0.24/llms.txt', 'sdk/v0.24/__next._tree.txt', 'sdk/v0.24.md']) {
      expect(cacheControlOf(file)).toBe(REVALIDATE)
    }
  })
})

describe('the type of a key', () => {
  it('is set explicitly, never inferred from a dotted path', () => {
    expect(contentTypeOf('sdk/v0.24/quickstart/index.html')).toMatch(/^text\/html/)
    expect(contentTypeOf('sdk/v0.24.md')).toMatch(/^text\/markdown/)
    expect(contentTypeOf('sdk/v0.24/llms.txt')).toMatch(/^text\/plain/)
    expect(contentTypeOf('sdk/v0.24/quickstart/index.txt')).toBe('text/x-component')
    expect(contentTypeOf('sdk/v0.24/__next._tree.txt')).toBe('text/x-component')
    expect(contentTypeOf('sdk/v0.24/_next/static/chunks/a.js')).toBe('application/javascript')
    expect(contentTypeOf('sdk/v0.24/urls.json')).toBe('application/json')
    expect(contentTypeOf('sdk/v0.24/sitemap.xml')).toBe('application/xml')
  })
})

describe('the upload of an object', () => {
  const manifest: ObjectManifest = {
    id: '0123456789abcdef',
    path: '/sdk',
    version: 'v0.24',
    latest: false,
    files: ['sdk/v0.24/index.html', 'sdk/v0.24.md', 'sdk/v0.24/urls.json'],
  }

  it('writes every key under the object prefix, and the completion marker last', () => {
    const plan = uploadPlan(manifest)
    expect(plan.map(({ key }) => key)).toEqual([
      'sdk/v0.24/0123456789abcdef/sdk/v0.24/index.html',
      'sdk/v0.24/0123456789abcdef/sdk/v0.24',
      'sdk/v0.24/0123456789abcdef/sdk/v0.24.md',
      'sdk/v0.24/0123456789abcdef/sdk/v0.24/urls.json',
      'sdk/v0.24/0123456789abcdef/object.json',
    ])
    expect(plan[1].type).toMatch(/^text\/html/)
  })

  it("refuses a file outside the line's paths before writing anything", () => {
    expect(() => uploadPlan({ ...manifest, files: [...manifest.files, 'llms.txt'] })).toThrow(/outside \/sdk\/v0\.24/)
    expect(() => uploadPlan({ ...manifest, files: [...manifest.files, 'sdk/v0.24/../../../outside-file'] })).toThrow(
      /outside \/sdk\/v0\.24/,
    )
  })

  it('refuses a manifest whose id, software or line is not one an object has', () => {
    expect(() => uploadPlan({ ...manifest, id: '../other' })).toThrow(/names no line object/)
    expect(() => uploadPlan({ ...manifest, path: '/sdk/../x' })).toThrow(/names no line object/)
    expect(() => uploadPlan({ ...manifest, version: 'v0.24/..' })).toThrow(/names no line object/)
  })

  it('accepts a platform package, whose path has several segments', () => {
    const plan = uploadPlan({
      ...manifest,
      path: '/ecosystem/packages/llm',
      files: ['ecosystem/packages/llm/v0.24/index.html'],
    })
    expect(plan[0].key).toBe('ecosystem/packages/llm/v0.24/0123456789abcdef/ecosystem/packages/llm/v0.24/index.html')
  })
})
