import { z } from 'zod'
import { errorResponseSchema } from '@qvac/inference/surface'

// Control messages between the browser client and its worker, beside the RPC
// bytes: mounting user-picked files, and closing the engine.

// By brand, not `instanceof`: a File from another realm, such as a same-origin
// iframe's file input, is a File without being an instance of this realm's.
const browserFileSchema = z.custom<File>(
  (value) => Object.prototype.toString.call(value) === '[object File]',
  'Expected a browser File'
)

export const browserFileMountSchema = z.object({
  path: z.string(),
  file: browserFileSchema
})

export const browserControlMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('qvac:mount-files'),
    id: z.number().int(),
    files: z.array(browserFileMountSchema).min(1)
  }),
  z.object({ type: z.literal('qvac:close'), id: z.number().int() })
])

export const browserControlResultSchema = z.object({
  type: z.literal('qvac:control-result'),
  id: z.number().int(),
  error: errorResponseSchema.optional()
})

export type BrowserFileMount = z.infer<typeof browserFileMountSchema>
export type BrowserControlMessage = z.infer<typeof browserControlMessageSchema>
export type BrowserControlResult = z.infer<typeof browserControlResultSchema>

/** A control message as sent, before the client numbers it. */
export type BrowserControlRequest = BrowserControlMessage extends infer M
  ? M extends unknown
    ? Omit<M, 'id'>
    : never
  : never
