'use client';
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SearchItemType,
  type SharedProps,
} from 'fumadocs-ui/components/dialog/search';
import { usePathname } from 'fumadocs-core/framework';
import { useDocsSearch } from 'fumadocs-core/search/client';
import { useMemo } from 'react';

import { lineLabelOf, readerScope } from '@/lib/retrieval-filter';

/** Where the index `app/search.json/route.ts` builds is published. */
const SEARCH_INDEX_URL = '/search.json';

/**
 * Names the documentation line a result belongs to when it is not the
 * current one, so a reader scanning titles never has to infer the release
 * from a URL they may not read.
 */
function labelLine(item: SearchItemType): SearchItemType {
  if (item.type === 'action') return item;
  const line = lineLabelOf(item.url);
  if (!line) return item;
  return { ...item, breadcrumbs: [line, ...(item.breadcrumbs ?? [])] };
}

/**
 * Fumadocs's `RootProvider` mounts this as the `Cmd/Ctrl+K` search dialog.
 *
 * It queries the static index in the browser, scoped to wherever the reader
 * opened it from: the query names the reader's scope, and only pages tagged
 * with it are retrieved. See `retrieval-filter.ts`.
 */
export default function DefaultSearchDialog(props: SharedProps) {
  const pathname = usePathname();
  const tag = useMemo(() => readerScope(pathname), [pathname]);

  // No `initDB` override: fumadocs-core's default already builds the
  // database `createFromSource` exports, and letting it own the
  // initialization keeps the client engine in lockstep with the server.
  const { search, setSearch, query } = useDocsSearch(
    { type: 'static', from: SEARCH_INDEX_URL, tag },
    [tag],
  );
  const items = useMemo(
    () => (query.data !== 'empty' ? query.data?.map(labelLine) : null),
    [query.data],
  );

  return (
    <SearchDialog
      search={search}
      onSearchChange={setSearch}
      isLoading={query.isLoading}
      {...props}
    >
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList items={items} />
      </SearchDialogContent>
    </SearchDialog>
  );
}

