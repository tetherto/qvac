/** The adapters, by the name that an entry of `surface` uses. */
import type { Adapter } from './adapter'
import { typescript } from './typescript'

export const ADAPTERS: Readonly<Record<string, Adapter>> = { typescript }
