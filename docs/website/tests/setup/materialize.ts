import { materializeLines } from '../../scripts/materialize-lines'

/**
 * Materializes every published line before the suite, as a build of every
 * line used to. No line's pages are committed under `content/docs/`: each is
 * extracted from the commit its versions file pins, and the tests that read
 * line content — links, sidebars, structure — read it from there. Lines whose
 * snapshot is current are reused, so a second run costs little.
 */
export default async function setup(): Promise<void> {
  await materializeLines({ log: () => {} })
}
