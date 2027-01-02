'use client';

import { DocsPage, type DocsPageProps } from 'fumadocs-ui/page';
import { useSyncExternalStore } from 'react';
import { read, shownLanguage, subscribe } from '@/lib/reference-language';
import type { Section } from '@/lib/reference-toc';

/** A page whose table of contents is the one of the language that it shows. */
export function ReferencePage({ sections, ...props }: Omit<DocsPageProps, 'toc'> & { sections: Record<string, Section[]> }) {
  const chosen = useSyncExternalStore(subscribe, read, () => '');
  return <DocsPage {...props} toc={sections[shownLanguage(chosen, Object.keys(sections))]} />;
}
