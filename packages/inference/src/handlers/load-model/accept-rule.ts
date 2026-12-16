/**
 * The one decision a registry download makes before its file is published:
 * accept it, or refuse it and say why. Six yes/no inputs, one answer. A size
 * check runs before it.
 *
 * A file is accepted only when a content address (a path that is the file's
 * own hash), an expected checksum or the record's checksum matched.
 * `test/fixtures/load-accept-cases.ts` lists the answer to all 64 inputs, and
 * `test/load-accept-rule.test.ts` replays every one against this function.
 */
export type LoadFacts = {
  /** The registry path is `sha256/<64 hex>`: the path carries the expected checksum. */
  addressPath: boolean
  /** SHA-256 of the file equals the one in the path. */
  addressMatches: boolean
  /** The caller or the catalog supplied a SHA-256. */
  hasExpected: boolean
  /** SHA-256 of the file equals it. */
  expectedMatches: boolean
  /** The registry record the file came through carries a SHA-256. */
  recordHasDigest: boolean
  /** SHA-256 of the file equals the record's. */
  recordMatches: boolean
}

export const LOAD_ACCEPT = 'accept'
export const LOAD_WRONG_ADDRESS = 'refuse: address does not match'
export const LOAD_WRONG_CHECKSUM = 'refuse: checksum does not match'
export const LOAD_NOTHING_TO_CHECK = 'refuse: nothing to check against'

export type LoadAnswer =
  | typeof LOAD_ACCEPT
  | typeof LOAD_WRONG_ADDRESS
  | typeof LOAD_WRONG_CHECKSUM
  | typeof LOAD_NOTHING_TO_CHECK

function checksumAnswer(matches: boolean): LoadAnswer {
  return matches ? LOAD_ACCEPT : LOAD_WRONG_CHECKSUM
}

export function judgeLoad(facts: LoadFacts): LoadAnswer {
  if (facts.addressPath) {
    if (!facts.addressMatches) return LOAD_WRONG_ADDRESS
    return facts.hasExpected ? checksumAnswer(facts.expectedMatches) : LOAD_ACCEPT
  }
  if (facts.hasExpected) return checksumAnswer(facts.expectedMatches)
  if (facts.recordHasDigest) return checksumAnswer(facts.recordMatches)
  return LOAD_NOTHING_TO_CHECK
}

const CHECKSUM_PATH = /^sha256\/([0-9a-f]{64})$/

/**
 * The SHA-256 a registry path names, when the whole path is `sha256/<64 hex>`.
 * Such a path is not a record's path: it is resolved to the record whose
 * `blobBinding.sha256` equals it, and the file is checked against the path.
 */
export function contentAddressOf(registryPath: string): string | undefined {
  return CHECKSUM_PATH.exec(registryPath)?.[1]
}
