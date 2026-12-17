import { describe, expect, it } from 'vitest';
import {
  allScopes,
  allowedLines,
  lineLabelOf,
  lineScope,
  pageScopes,
  readerScope,
  SITE_SCOPE,
} from '../src/lib/retrieval-filter';
import { collectionOf, inkeepMetaTags, pageAttributes } from '../src/lib/page-attributes';
import {
  documentedSoftwareOfKind,
  getCurrentLine,
  versionOfFolder,
} from '../src/lib/versions';

/**
 * What a query issued from a given page is allowed to reach. The index
 * retrieves only pages tagged with the scope a query names, so what is tested
 * here is the contract both halves share: the scope each reader names, and
 * the scopes each page is tagged with. The leakage measured is structural —
 * from every scope, no other line of the reader's own collection is tagged.
 */

const SDK = documentedSoftwareOfKind('product').find(
  (software) => software.path === '/sdk',
)!;
const CLI = documentedSoftwareOfKind('product').find(
  (software) => software.path === '/cli',
)!;

const SDK_CURRENT = versionOfFolder(getCurrentLine(SDK)!.folder);
const SDK_OLDER = SDK.versions.find(
  (version) => version.version !== SDK_CURRENT,
)!.version;
const CLI_CURRENT = versionOfFolder(getCurrentLine(CLI)!.folder);
const RAG = documentedSoftwareOfKind('product').find(
  (software) => software.path === '/rag',
)!;
const RAG_CURRENT = versionOfFolder(getCurrentLine(RAG)!.folder);

describe('pageAttributes', () => {
  it('states the line of a page that carries no version in its URL', () => {
    expect(pageAttributes('/sdk/quickstart')).toEqual({
      collection: 'SDK',
      package: '@qvac/sdk',
      line: SDK_CURRENT,
      currentLine: true,
    });
  });

  it('states the line of a page that carries one', () => {
    expect(pageAttributes(`/sdk/${SDK_OLDER}/quickstart`)).toEqual({
      collection: 'SDK',
      package: '@qvac/sdk',
      line: SDK_OLDER,
      currentLine: false,
    });
  });

  it('states the unreleased line of a preview page, not the current one', () => {
    expect(pageAttributes('/sdk/preview/quickstart')).toEqual({
      collection: 'SDK',
      package: '@qvac/sdk',
      line: 'preview',
      currentLine: false,
    });
  });

  it('gives an unversioned page a collection and no line', () => {
    expect(pageAttributes('/ecosystem/addons')).toEqual({
      collection: 'Ecosystem',
    });
  });

  it('publishes them as the meta tags the crawler reads', () => {
    expect(inkeepMetaTags(`/sdk/${SDK_OLDER}/quickstart`)).toEqual({
      'inkeep:collection': 'SDK',
      'inkeep:package': '@qvac/sdk',
      'inkeep:line': SDK_OLDER,
      'inkeep:current_line': 'false',
    });
    expect(inkeepMetaTags('/resources')).toEqual({
      'inkeep:collection': 'Resources',
    });
  });
});

describe('allowedLines', () => {
  it('answers a reader on the preview line from the current line', () => {
    expect(allowedLines('/sdk/preview/quickstart')).toContainEqual({
      collection: 'SDK',
      line: SDK_CURRENT,
      current: true,
    });
  });

  it('takes the reader’s own line where the reader is', () => {
    const allowed = allowedLines(`/sdk/${SDK_OLDER}/quickstart`);
    expect(allowed).toContainEqual({
      collection: 'SDK',
      line: SDK_OLDER,
      current: false,
    });
  });

  it('takes the current line of every other versioned collection', () => {
    const allowed = allowedLines(`/sdk/${SDK_OLDER}/quickstart`);
    expect(allowed).toContainEqual({
      collection: 'CLI',
      line: CLI_CURRENT,
      current: true,
    });
    expect(allowed).toContainEqual({
      collection: 'RAG',
      line: RAG_CURRENT,
      current: true,
    });
  });

  it('takes every current line when the reader is outside them all', () => {
    expect(allowedLines('/ecosystem/addons')).toEqual(
      documentedSoftwareOfKind('product').map((software) => ({
        collection: collectionOf(software.path),
        line: versionOfFolder(getCurrentLine(software)!.folder),
        current: true,
      })),
    );
  });

  it('allows exactly one line per collection, wherever the reader is', () => {
    for (const pathname of [
      '/',
      '/sdk',
      `/sdk/${SDK_OLDER}`,
      `/sdk/${SDK_OLDER}/reference/api`,
      '/cli/http-server',
      '/resources/docs-for-ai-agents',
    ]) {
      const collections = allowedLines(pathname).map((entry) => entry.collection);
      expect(new Set(collections).size).toBe(collections.length);
    }
  });
});

describe('readerScope', () => {
  it('scopes a reader outside every line to the site', () => {
    for (const pathname of ['/', '/ecosystem/addons', '/resources/docs-for-ai-agents']) {
      expect(readerScope(pathname)).toBe(SITE_SCOPE);
    }
  });

  it('scopes a reader on the current line to it, though its URL has no version', () => {
    expect(readerScope('/sdk/quickstart')).toBe(lineScope('SDK', SDK_CURRENT));
  });

  it('scopes a reader on an older line to that line', () => {
    expect(readerScope(`/sdk/${SDK_OLDER}/quickstart`)).toBe(
      lineScope('SDK', SDK_OLDER),
    );
  });

  it('scopes a reader on the preview line to the current line', () => {
    expect(readerScope('/sdk/preview/quickstart')).toBe(
      lineScope('SDK', SDK_CURRENT),
    );
  });

  it('names only scopes the site publishes', () => {
    for (const pathname of ['/', '/sdk', `/sdk/${SDK_OLDER}`, '/cli/http-server', '/rag']) {
      expect(allScopes()).toContain(readerScope(pathname));
    }
  });
});

describe('pageScopes', () => {
  it('finds an unversioned page from every scope', () => {
    expect(pageScopes('/ecosystem/addons')).toEqual(allScopes());
    expect(pageScopes('/resources/docs-for-ai-agents')).toEqual(allScopes());
  });

  it('finds a current-line page from the site, its own line, and every other collection', () => {
    const scopes = pageScopes('/sdk/quickstart');
    expect(scopes).toContain(SITE_SCOPE);
    expect(scopes).toContain(lineScope('SDK', SDK_CURRENT));
    for (const version of CLI.versions) {
      expect(scopes).toContain(lineScope('CLI', version.version));
    }
    for (const version of RAG.versions) {
      expect(scopes).toContain(lineScope('RAG', version.version));
    }
  });

  it('never finds a current-line page from an older line of its own collection', () => {
    expect(pageScopes('/sdk/quickstart')).not.toContain(lineScope('SDK', SDK_OLDER));
  });

  it('finds an older-line page only from its own line', () => {
    expect(pageScopes(`/sdk/${SDK_OLDER}/quickstart`)).toEqual([
      lineScope('SDK', SDK_OLDER),
    ]);
  });

  it('finds a preview page from no scope', () => {
    expect(pageScopes('/sdk/preview/quickstart')).toEqual([]);
  });

  it('agrees with allowedLines for every scope and every line', () => {
    // The tags are only a replay of allowedLines: from every scope, a line's
    // pages carry the scope exactly when that scope's reader may reach it.
    const lines = documentedSoftwareOfKind('product').flatMap((software) =>
      software.versions.map((entry) => ({
        collection: collectionOf(software.path)!,
        line: entry.version,
        url: entry.folder.startsWith('(')
          ? `${software.path}/page`
          : `${software.path}/${entry.version}/page`,
      })),
    );
    const readers = ['/', ...lines.map(({ url }) => url)];
    for (const reader of readers) {
      const allowed = allowedLines(reader);
      for (const { collection, line, url } of lines) {
        const reachable = allowed.some(
          (entry) => entry.collection === collection && entry.line === line,
        );
        expect(pageScopes(url).includes(readerScope(reader))).toBe(reachable);
      }
    }
  });
});

describe('lineLabelOf', () => {
  it('labels a result from a line that is not the current one', () => {
    expect(lineLabelOf(`https://docs.qvac.tether.io/sdk/${SDK_OLDER}/quickstart/`)).toBe(
      SDK_OLDER,
    );
  });

  it('leaves the current line and unversioned pages unlabelled', () => {
    expect(lineLabelOf('https://docs.qvac.tether.io/sdk/quickstart/')).toBeNull();
    expect(lineLabelOf('/ecosystem/addons')).toBeNull();
  });
});
