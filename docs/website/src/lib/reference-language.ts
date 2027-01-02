/** One choice for every reference of the site, kept in the browser of the reader. */
const KEY = 'docs-reference-language';
const CHANGED = 'docs-reference-language-changed';

export function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** A browser can forbid the storage: the choice then lasts while the page is open. */
let fallback = '';

export function read(): string {
  try {
    return window.localStorage.getItem(KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

export function choose(language: string): void {
  fallback = language;
  try {
    window.localStorage.setItem(KEY, language);
  } catch {
    // Kept in `fallback`.
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** The language that a page shows: the chosen one, or its first one when it does not have it. */
export function shownLanguage(chosen: string, available: readonly string[]): string {
  return available.includes(chosen) ? chosen : available[0];
}
