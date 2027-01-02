'use client';

import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { choose, read, shownLanguage, subscribe } from '@/lib/reference-language';

export interface LanguagePanel {
  slug: string;
  label: string;
  content: ReactNode;
}

/**
 * Shows one language at a time. When the chosen one is not in the page, it
 * shows the first one and keeps the choice for the next page. Every language
 * is in the HTML, so a link into a hidden one opens it.
 */
export function LanguagePanels({ panels }: { panels: LanguagePanel[] }) {
  const chosen = useSyncExternalStore(subscribe, read, () => '');
  const active = shownLanguage(chosen, panels.map(({ slug }) => slug));

  useEffect(() => {
    const open = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      const panel = target?.closest<HTMLElement>('[data-reference-language]');
      if (!target || !panel) return;
      if (panel.hidden) choose(panel.dataset.referenceLanguage ?? '');
      requestAnimationFrame(() => target.scrollIntoView());
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);

  return (
    <>
      <div role="tablist" aria-label="Language" className="not-prose mb-6 flex gap-6 overflow-x-auto overflow-y-hidden border-b border-fd-border">
        {panels.map(({ slug, label }, at) => (
          <button
            key={slug}
            type="button"
            role="tab"
            id={`language-${slug}`}
            aria-selected={slug === active}
            aria-controls={`panel-${slug}`}
            tabIndex={slug === active ? 0 : -1}
            onClick={() => choose(slug)}
            onKeyDown={(event) => {
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (step === 0) return;
              const next = panels[(at + step + panels.length) % panels.length].slug;
              choose(next);
              document.getElementById(`language-${next}`)?.focus();
            }}
            className={`whitespace-nowrap py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fd-ring ${
              slug === active ? 'border-b-2 border-fd-primary text-fd-foreground' : 'text-fd-muted-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {panels.map(({ slug, content }) => (
        <div key={slug} role="tabpanel" id={`panel-${slug}`} aria-labelledby={`language-${slug}`} data-reference-language={slug} hidden={slug !== active}>
          {content}
        </div>
      ))}
    </>
  );
}
