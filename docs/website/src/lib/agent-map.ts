/**
 * Where an agent goes with what it has: a command, an endpoint, or the name of
 * a package whose commands are now in another one. The root `llms.txt` shows
 * it. It says how each one starts, and lists none: every agent reads that file.
 */
import type { Starts } from './generated-reference';
import type { VersionsFile } from './versions-file';

type Collection = Pick<VersionsFile, 'package' | 'path' | 'forwards' | 'former' | 'lines'>;

const list = (items: readonly string[], word: string) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;
const code = (text: string) => `\`${text}\``;

export function agentMap(
  collections: readonly Collection[],
  startsOf: (collection: Collection) => Starts | undefined,
): string[] {
  const published = collections.filter(({ lines }) => lines.length > 0);
  return published.flatMap((collection) => {
    const index = `${code(collection.package)}, in ${collection.path}/llms.txt`;
    // With no generated reference, only the values of the collections say something.
    const forwarded = collections.flatMap(({ forwards = [] }) => forwards.filter((item) => item.package === collection.package).map(({ command }) => command));
    const { commands, endpoints } = startsOf(collection) ?? { commands: forwarded, endpoints: [] };
    return [
      ...(commands.length > 0 ? [`- A command that starts with ${list(commands.map(code), 'or')}: ${index}`] : []),
      ...(endpoints.length > 0 ? [`- An HTTP endpoint that starts with ${list(endpoints.map(code), 'or')}: ${index}`] : []),
      ...(collection.former ?? []).flatMap(({ path: old, versions }) => {
        const owner = collections.find((other) => other.path === old);
        if (!owner || versions.length === 0) return [];
        const kept = versions.filter((version) => collection.lines.some((line) => line.version === version));
        return [
          `- ${code(owner.package)} ${versions[0]} and earlier: its commands are now in ${index}. ${kept.length > 0 ? `Of those versions, the documentation has only ${list(kept, 'and')}` : 'The documentation of those versions is not published'}`,
        ];
      }),
    ];
  });
}
