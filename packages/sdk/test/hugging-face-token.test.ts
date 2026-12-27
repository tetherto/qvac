import test from 'brittle'
import { reconstructError } from '@/client/rpc/rpc-error'
import { summarizeRequest } from '@/logging/utils'
// Built with @qvac/inference's classes and envelope, as the worker sends them.
import {
  HuggingFaceTokenRejectedError as InferenceTokenRejectedError,
  HuggingFaceTokenRequiredError as InferenceTokenRequiredError,
  createErrorResponse
} from '@qvac/inference/surface'
import { HuggingFaceTokenRejectedError, HuggingFaceTokenRequiredError } from '@/utils/errors-server'

const URL = 'https://huggingface.co/org/gated/resolve/main/model.gguf'

test('reconstructError: a refused Hugging Face file keeps its class, url and status', (t) => {
  const required = reconstructError(createErrorResponse(new InferenceTokenRequiredError(URL, 401)))
  t.ok(required instanceof HuggingFaceTokenRequiredError)
  t.absent(required instanceof HuggingFaceTokenRejectedError)
  t.is((required as HuggingFaceTokenRequiredError).url, URL)
  t.is((required as HuggingFaceTokenRequiredError).httpStatus, 401)
  t.is((required as HuggingFaceTokenRequiredError).code, 53021)

  const rejected = reconstructError(createErrorResponse(new InferenceTokenRejectedError(URL, 403)))
  t.ok(rejected instanceof HuggingFaceTokenRejectedError)
  t.is((rejected as HuggingFaceTokenRejectedError).url, URL)
  t.is((rejected as HuggingFaceTokenRejectedError).httpStatus, 403)
  t.is((rejected as HuggingFaceTokenRejectedError).code, 53022)
})

test('the SDK exports the classes @qvac/inference throws, so an in-process error matches them', (t) => {
  t.ok(new InferenceTokenRequiredError(URL, 401) instanceof HuggingFaceTokenRequiredError)
  t.ok(new InferenceTokenRejectedError(URL, 403) instanceof HuggingFaceTokenRejectedError)
})

test('the request summary the client logs holds no token', (t) => {
  t.alike(summarizeRequest({ type: 'setHuggingFaceToken', token: 'hf_secret' }), {
    type: 'setHuggingFaceToken',
    token: '[redacted]'
  })
})

test('the owner sets and clears the token on the worker, and a session cannot', async function (t) {
  t.timeout(60_000)

  delete process.env['QVAC_WORKER_PATH']

  const { setHuggingFaceToken } = await import('@/client/api')
  const { openSession } = await import('@/client/session')
  const { close } = await import('@/client/rpc/rpc-client')
  const { resetSessionRegistry } = await import('@/client/session-registry')
  const { OwnerOnlyError } = await import('@/utils/errors-server')
  const { RequestValidationFailedError } = await import('@/utils/errors-client')

  t.teardown(async () => {
    resetSessionRegistry()
    await close()
  })

  await setHuggingFaceToken('hf_owner')
  await setHuggingFaceToken('hf_replaced')

  const session = openSession({ name: 'token-test' })
  await session.opened
  t.is(
    (session as unknown as Record<string, unknown>)['setHuggingFaceToken'],
    undefined,
    'a session handle has no method for the token'
  )
  for (const token of ['hf_other', null]) {
    const refused = await setHuggingFaceToken(token, { sessionId: session.sessionId }).then(
      () => undefined,
      (error: unknown) => error
    )
    t.ok(refused instanceof OwnerOnlyError, `a session id on the call is refused: ${token}`)
  }
  await session.close()

  const malformed = await setHuggingFaceToken('hf_a b').then(
    () => undefined,
    (error: unknown) => error
  )
  t.ok(
    malformed instanceof RequestValidationFailedError,
    'a value that cannot be a header is refused'
  )
  t.absent(
    String((malformed as Error).message).includes('hf_a b'),
    'the refusal does not repeat the token'
  )

  await setHuggingFaceToken(null)
})
