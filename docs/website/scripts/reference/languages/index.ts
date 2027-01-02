import type { Language } from '../language'
import { kotlin } from './kotlin'
import { python } from './python'
import { swift } from './swift'
import { typescript } from './typescript'

/** By the name of the client in the contract. */
export const LANGUAGES: Readonly<Record<string, Language>> = Object.fromEntries([typescript, python, kotlin, swift].map((language) => [language.client, language]))
