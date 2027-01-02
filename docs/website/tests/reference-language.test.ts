import { beforeEach, describe, expect, it, vi } from 'vitest'

/** A browser with a memory. Each page that opens loads the module again. */
let stored: Map<string, string>
let blocked = false
async function openPage() {
  const page = new EventTarget()
  const fail = () => {
    throw new Error('The storage is blocked')
  }
  vi.stubGlobal('window', Object.assign(page, {
    localStorage: {
      getItem: (key: string) => (blocked ? fail() : stored.get(key) ?? null),
      setItem: (key: string, value: string) => (blocked ? fail() : void stored.set(key, value)),
    },
  }))
  vi.resetModules()
  return import('../src/lib/reference-language')
}

beforeEach(() => {
  stored = new Map()
  blocked = false
})

describe('the language of the reference', () => {
  it('is the same in the next page', async () => {
    ;(await openPage()).choose('python')
    const next = await openPage()
    expect(next.shownLanguage(next.read(), ['typescript', 'python'])).toBe('python')
  })

  it('is the first one of a page that does not have the chosen one, which is kept', async () => {
    ;(await openPage()).choose('swift')
    const page = await openPage()
    expect(page.shownLanguage(page.read(), ['typescript', 'python'])).toBe('typescript')
    expect(page.read()).toBe('swift')
  })

  it('tells every selector of the page', async () => {
    const page = await openPage()
    const changed = vi.fn()
    const stop = page.subscribe(changed)
    page.choose('kotlin')
    expect(changed).toHaveBeenCalledTimes(1)
    stop()
    page.choose('python')
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('works in a page whose browser blocks the storage', async () => {
    blocked = true
    const page = await openPage()
    page.choose('python')
    expect(page.read()).toBe('python')
  })
})
