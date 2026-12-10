import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { createCorsOriginMatcher } from '@/serve/core/cors'
import { HttpError } from '@/serve/lib/http-error'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export interface OriginGuardOptions {
  /** Browser origins allowed to change server state: the resolved CORS allowlist. */
  origins: readonly string[]
}

// A form or multipart POST is a CORS simple request: the browser sends it
// cross-site without a preflight and only hides the response, so the request
// still runs. CORS does not cover WebSocket upgrades at all. Requests without
// an Origin header come from non-browser clients and pass. Admin routes and
// routes with `checkOrigin` check every method, reads included: a GET that
// loads a model or starts work must set `checkOrigin`.
// lunte-disable-next-line require-await
const plugin: FastifyPluginAsync<OriginGuardOptions> = async (app, opts) => {
  const matchOrigin = createCorsOriginMatcher(opts.origins)
  function originAllowed(origin: string | undefined): boolean {
    let allowed = false
    matchOrigin(origin, (_error, ok) => {
      allowed = ok === true
    })
    return allowed
  }

  // lunte-disable-next-line require-await
  app.addHook('onRequest', async (req) => {
    const config = req.routeOptions.config
    const checkAll = config?.admin === true || config?.checkOrigin === true
    if (READ_METHODS.has(req.method) && !req.ws && !checkAll) return
    if (originAllowed(req.headers.origin)) return
    throw new HttpError(
      403,
      'origin_not_allowed',
      'Browser requests that change server state must come from an origin in --cors-origin or serve.cors.origins.'
    )
  })
}

export default fp(plugin, { name: 'qvac-origin-guard' })
