'use client';

import { useEffect, useState } from 'react';
import { SidebarTabsDropdown } from 'fumadocs-ui/components/sidebar/tabs/dropdown';
import { usePathname } from 'fumadocs-core/framework';
import {
  collectionOfPath,
  destinationsFor,
  loadPublishedLines,
  type CollectionLines,
} from '@/lib/lines';

/**
 * The control that moves a reader between documentation lines.
 *
 * It is the sidebar's own collection control given the lines instead of the
 * collections, so the two read as one mechanism at two scopes and neither
 * carries styling, navigation, or active-state logic of its own. Rendered in
 * the sidebar's `banner` slot, which the notebook layout places after the
 * collection control and before the navigation tree — the switcher belongs to
 * the tree below it, since every entry there changes when the line changes.
 *
 * Every published line is its own build, so a page knows only the lines its
 * build holds. It renders those first, then reads the collection's published
 * lines from the shell's `versions.json` and each line's page inventory from
 * that line's `urls.json`. A page built before a newer line was published
 * therefore still offers it, and a switch lands on the same page in the
 * target line, or on its index when the line lacks the page or its inventory
 * cannot be read.
 */
export function LineSwitcher({
  collections,
}: {
  collections: CollectionLines[];
}) {
  const pathname = usePathname();
  const built = collectionOfPath(collections, pathname);
  const [published, setPublished] = useState<CollectionLines | null>(null);

  useEffect(() => {
    if (!built) return;
    let cancelled = false;
    loadPublishedLines(built).then((lines) => {
      if (!cancelled && lines) setPublished(lines);
    });
    return () => {
      cancelled = true;
    };
  }, [built?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // A result loaded for another collection is stale: the reader navigated
  // away, client-side, before or after it arrived.
  if (!built) return null;
  const collection = published?.path === built.path ? published : built;

  const options = destinationsFor(collection, pathname).map(({ line, url }) => ({
    url,
    title: line.title,
    // What makes the reader's line the selected one: `isTabActive` reads this
    // set before falling back to prefix-matching the option's own URL, which
    // would match every line at once for the page they all share.
    urls: new Set(line.urls),
  }));

  return <SidebarTabsDropdown options={options} />;
}
