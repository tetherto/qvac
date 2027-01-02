/** The names that the reference makes from the ones of the code. */

/** The words of a name, in lower case: `loadModel`, `load_model` and `LoadModel` are equal. */
export const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())

/** In an address: `load-model`. */
export const kebab = (name: string): string => wordsOf(name).join('-')

/** As the name of a type: `ModelConfig`. */
export const pascal = (name: string): string => wordsOf(name).map((word) => word[0].toUpperCase() + word.slice(1)).join('')

/** The same name in every language. */
export const plain = (name: string): string => wordsOf(name).join('')

/** The name of one item of a list: `operations`, `Operation`. */
export const singular = (name: string): string => (/[^s]s$/.test(name) ? name.replace(/ies$/, 'y').replace(/s$/, '') : `${name}Item`)

/** A name of the surface without what tells it from an equal one: `Logger@types`. */
export const shown = (name: string): string => name.replace(/@.*$/, '')
