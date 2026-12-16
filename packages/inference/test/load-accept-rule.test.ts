import test from 'brittle'
import {
  contentAddressOf,
  judgeLoad,
  LOAD_ACCEPT,
  type LoadFacts
} from '@/handlers/load-model/accept-rule'
import { LOAD_ACCEPT_CASES } from './fixtures/load-accept-cases'

function factsOf(request: string): LoadFacts {
  const bit = (index: number) => request[index] === '1'
  return {
    addressPath: bit(0),
    addressMatches: bit(1),
    hasExpected: bit(2),
    expectedMatches: bit(3),
    recordHasDigest: bit(4),
    recordMatches: bit(5)
  }
}

test('judgeLoad: answers each of its 64 inputs as listed', (t) => {
  t.is(LOAD_ACCEPT_CASES.length, 64)
  t.is(new Set(LOAD_ACCEPT_CASES.map(([request]) => request)).size, 64, 'no input is repeated')
  for (const [request, answer] of LOAD_ACCEPT_CASES) {
    t.is(judgeLoad(factsOf(request)), answer, request)
  }
})

test('judgeLoad: nothing is accepted unless something matched', (t) => {
  for (const [request] of LOAD_ACCEPT_CASES) {
    const facts = factsOf(request)
    if (judgeLoad(facts) !== LOAD_ACCEPT) continue
    const matched =
      (facts.addressPath && facts.addressMatches) ||
      (facts.hasExpected && facts.expectedMatches) ||
      (facts.recordHasDigest && facts.recordMatches)
    t.ok(matched, request)
  }
})

test('contentAddressOf: only a whole sha256/<64 lowercase hex> path is a checksum path', (t) => {
  const checksum = 'ab'.repeat(32)
  t.is(contentAddressOf(`sha256/${checksum}`), checksum)
  t.is(contentAddressOf(`blake3/${checksum}`), undefined)
  t.is(contentAddressOf(`sha256/${checksum}.gguf`), undefined)
  t.is(contentAddressOf(`sha256/${checksum.toUpperCase()}`), undefined)
  t.is(contentAddressOf(`sha256/${checksum.slice(2)}`), undefined)
  t.is(contentAddressOf(`models/sha256/${checksum}`), undefined)
  t.is(contentAddressOf('qvac_models_compiled/ggml/model.gguf'), undefined)
})
