import { describe, expect, it } from 'vitest'
import { currentAddress } from '../src/lib/moved-pages'

const before = (page: string) => page === '/sdk/reference/api'
const after = (page: string) => page === '/sdk/api'

describe('a link to a page that has another address in the current line', () => {
  it('goes to the new one, when the line has it', () => {
    expect(currentAddress('/sdk/reference/api#loadmodel', after)).toBe('/sdk/api#loadmodel')
    expect(currentAddress('/sdk/reference/api/', after)).toBe('/sdk/api')
  })

  it('goes to the old one, while the line does not have the new one', () => {
    expect(currentAddress('/sdk/api/load-model', before)).toBe('/sdk/reference/api#loadmodel')
    expect(currentAddress('/sdk/api', before)).toBe('/sdk/reference/api')
  })

  it('goes to the section of a command, while the line has no page for it', () => {
    const old = (page: string) => page === '/sdk-tools'
    expect(currentAddress('/sdk-tools/cli/serve', old)).toBe('/sdk-tools#qvac-sdk-serve')
    expect(currentAddress('/sdk-tools/cli', old)).toBe('/sdk-tools')
  })

  it('does not change when the line has its page', () => {
    expect(currentAddress('/sdk/api/load-model', after)).toBe('/sdk/api/load-model')
    expect(currentAddress('/sdk/reference/api#loadmodel', before)).toBe('/sdk/reference/api#loadmodel')
    expect(currentAddress('/sdk/configuration', after)).toBe('/sdk/configuration')
  })
})
