import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { deleteCache } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { namedKvCacheRetention } from '@/serve/lib/named-kv-cache'
import { SDK_TOOLS_APP_NAME } from '@/app-name'

const reclaimResult = z.object({
  object: z.literal('kv_cache.reclaim'),
  deleted: z.literal(true)
})

// Built when the routes register, so it names the app this server runs as.
function description(): string {
  const appName = process.env['QVAC_APP_NAME']?.trim() || SDK_TOOLS_APP_NAME
  return `
Reclaim the automatic KV cache on disk.

Chat requests cache their conversation prefix under \`~/.qvac/apps/<app>/kv-cache\` so a
follow-up turn only prefills the new tail. Those caches are already bounded — a
4 GiB least-recently-used quota on desktop (512 MiB on mobile) and a 24-hour
idle TTL, swept at most every five minutes — so the directory does not grow
without limit and a sweeper of your own is not needed. This frees them
immediately instead of waiting for the policy, for when reclaiming disk matters
more than keeping conversations warm.

Removes every automatic cache no in-flight request is using. Deleting one costs
the next turn a full prefill instead of a partial one; no conversation content
is lost, since a KV cache is derived data.

Caches named on \`/v1/chat/completions\` or \`/v1/responses\` (with
\`X-QVAC-KV-Cache-Key\`, \`metadata.qvac_kv_cache_key\` or \`prompt_cache_key\`)
follow the same quota and TTL, and this endpoint removes every one this server
has used and no request is using now. Those of other processes are left to the TTL,
and a cache any running QVAC process is using is never deleted.

Other caller-owned *named* caches (\`completion({ kvCache: "my-session" })\`) sit
outside the retention policy and outside this endpoint. Use the SDK's
\`deleteCache({ kvCacheKey })\` for those, or \`deleteCache({ all: true })\` to
clear the directory wholesale.

**Scope is the app, not this server.** The server runs as the app \`${appName}\`
unless its config sets \`appName\`, and that app's cache directory is shared by
every process of the app under the same home directory, so their automatic
caches are reclaimed too — the same scope the automatic sweep acts on. Other
apps keep their own caches.
`.trim()
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  app.delete(
    '/qvac/v1/kv_cache',
    {
      schema: {
        response: { 200: reclaimResult },
        tags: ['KV Cache'],
        summary: 'Reclaim automatic KV cache',
        description: description()
      }
    },
    async () => {
      try {
        await deleteCache({ auto: true })
        await namedKvCacheRetention.sweep({ all: true })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        app.qvac.logger.error(`  kv-cache reclaim failed: ${message}`)
        throw new HttpError(500, 'kv_cache_reclaim_failed', 'Failed to reclaim KV cache.')
      }
      return { object: 'kv_cache.reclaim' as const, deleted: true as const }
    }
  )
}

export default plugin
