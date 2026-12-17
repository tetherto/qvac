'use client';

import type { SharedProps } from 'fumadocs-ui/components/dialog/search';
import {
  InkeepModalSearch,
  type InkeepModalSearchProps,
} from '@inkeep/cxkit-react';
import { usePathname } from 'fumadocs-core/framework';
import { useEffect, useMemo, useState } from 'react';

import { lineLabelOf, retrievalFilter } from '@/lib/retrieval-filter';

/**
 * Fumadocs's `RootProvider` mounts this as the `Cmd/Ctrl+K` search
 * dialog: Inkeep's search-only modal, with no chat view.
 */
export default function CustomDialog(props: SharedProps) {
  const [syncTarget, setSyncTarget] = useState<HTMLElement | null>(null);
  const { open, onOpenChange } = props;

  // Scoped to wherever the reader opened the modal from, so a search started
  // on an older line answers from that line. Recomputed on navigation, since
  // the widget stays mounted once opened.
  const pathname = usePathname();
  const filters = useMemo(() => retrievalFilter(pathname), [pathname]);

  useEffect(() => {
    setSyncTarget(document.documentElement);
  }, []);

  // Body-scroll lock + scrollbar-gutter compensation while the Cmd+K
  // modal is open. Inkeep's modal does not apply `overflow: hidden` /
  // padding compensation on `<html>` (verified at runtime: only
  // `body { pointer-events: none }` is added), so without this hook
  // the page body and any `position: fixed` children shift horizontally
  // by the scrollbar width when the scrollbar disappears.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!open) return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const previousPaddingRight = root.style.paddingRight;
    const scrollbarWidth = window.innerWidth - root.clientWidth;
    if (scrollbarWidth > 0) {
      root.style.paddingRight = `${scrollbarWidth}px`;
    }
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = previousOverflow;
      root.style.paddingRight = previousPaddingRight;
    };
  }, [open]);

  // Lazy-mount. Fumadocs's
  // `RootProvider` always mounts this `SearchDialog`, which means the
  // Inkeep tree (and its inline `<script>`) was being added to every
  // page render. Holding the modal out of the tree until the user
  // first triggers Cmd/Ctrl+K removes the warning from the initial
  // GET / hydration; the widget then stays alive across close/reopen
  // so query history and session state are preserved.
  const [hasOpenedOnce, setHasOpenedOnce] = useState(false);
  if (open && !hasOpenedOnce) {
    setHasOpenedOnce(true);
  }

  const config: InkeepModalSearchProps = {
    baseSettings: {
      apiKey: process.env.NEXT_PUBLIC_INKEEP_API_KEY!,
      primaryBrandColor: '#16E3C1',
      organizationDisplayName: 'QVAC',
      colorMode: {
        sync: {
          target: syncTarget,
          attributes: ['class'],
          isDarkMode: (attributes) => !!attributes.class?.includes('dark'),
        },
      },
      // A result from an older line says so, so a reader scanning titles is
      // never left to infer the release from a URL they may not read.
      transformSource: (source) => {
        const line = lineLabelOf(source.url);
        return line ? { tag: line } : {};
      },
    },
    modalSettings: {
      isOpen: open,
      onOpenChange,
      // Avoid reacting to the default `[data-inkeep-modal-trigger]` custom
      // trigger; Fumadocs opens this dialog itself.
      triggerSelector: '[data-inkeep-modal-trigger="search"]',
    },
    searchSettings: { filters },
  };

  if (!hasOpenedOnce) return null;

  return <InkeepModalSearch {...config} />;
}
