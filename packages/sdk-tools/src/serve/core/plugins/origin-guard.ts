import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { createCorsOriginMatcher } from '@/serve/core/cors'
import { HttpError } from '@/serve/lib/http-error'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export interface OriginGuardOptions {
  /** Browser origins allowed to change server state: the resolved CORS allowlist. */
  origins: readonly string[]
  /**
   * Accept `Sec-Fetch-Site: same-origin` without an Origin match. Safe only
   * while the Host check runs: with any Host allowed, a DNS-rebinding page is
   * same-origin too.
   */
  trustSameOrigin: boolean
}

// A form or multipart POST is a CORS simple request: the browser sends it
// cross-site without a preflight and only hides the response, so the request
// still runs. CORS does not cover WebSocket upgrades at all. Admin routes and
// routes with `checkOrigin` check every method, reads included: a GET that
// loads a model or starts work must set `checkOrigin`.
//
// A browser omits Origin on a cross-site navigation or `<img>`/`<video>` GET,
// but sends Sec-Fetch-Site, so a request without Origin passes only when that
// header is absent (curl, SDKs, agents) or says the user typed the URL.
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
    const origin = req.headers.origin
    const site = req.headers['sec-fetch-site']
    // A page served by this server, such as Swagger UI on a non-loopback host.
    if (opts.trustSameOrigin && site === 'same-origin') return
    if (origin === undefined) {
      if (site === undefined || site === 'none') return
    } else if (originAllowed(origin)) {
      return
    }
    throw new HttpError(
      403,
      'origin_not_allowed',
      'Browser requests to this route must come from an origin in --cors-origin or serve.cors.origins.'
    )
  })
}

export default fp(plugin, { name: 'qvac-origin-guard' })
