import type { Node, Root } from 'fumadocs-core/page-tree';
import {
  computeSectionVersionUrl,
  declaredSoftware,
  documentedSoftwareOfKind,
  getCurrentLine,
  getDocumentedSoftware,
  navigableLines,
  PREVIEW,
  type DocumentedSoftware,
  type DocumentedVersion,
  type NavigableLine,
  MOCK_PACKAGES,
} from '@/lib/versions';
import { rendersLine } from '@/lib/build-target';
import { resolveIcon } from '@/lib/resolveIcon';

/**
 * Each top-level node of the composed tree is a collection, declared as a
 * folder with `root: true`. That flag is what makes Fumadocs treat it as a
 * Layout Tab and scope the sidebar to it: the framework matches the pathname
 * against the tree, takes the last root folder on that path as the active
 * root, and renders only that root's children.
 *
 * A collection's `index` is where its tab lands. It is not rendered as a
 * sidebar entry, so every collection also carries an explicit overview page
 * among its children — otherwise the overview would be reachable from the
 * tab but not from the sidebar.
 *
 * Every URL is collection-scoped, matching where the page lives under
 * `content/docs/<collection>`. The framework resolves the active collection by
 * matching the pathname against the tree, so these prefixes are what makes a
 * page activate its own tab.
 *
 * Navigation is declared in two dialects, by collection:
 *
 *   - An unversioned collection is declared here, by hand, as the `children`
 *     of its descriptor below.
 *   - A versioned collection declares nothing here. Each of its documentation
 *     lines carries its own `meta.json` files under
 *     `content/docs/<collection>/<folder>/`, and one root folder per line is
 *     composed from them at build time. Two lines can therefore order, add, or
 *     drop entries independently, and cutting a line copies its navigation
 *     along with its pages — the folder is the whole of it.
 */

/**
 * A package's name in navigation: the last segment of its path, which is also
 * how its URL names it — `/ecosystem/packages/translation-nmtcpp`.
 */
function packageName(software: DocumentedSoftware): string {
  return software.path.slice(software.path.lastIndexOf('/') + 1);
}

/** The line of a package a sidebar is drawn for, with that line's own pages. */
interface OpenPackageLine {
  software: DocumentedSoftware;
  index: string;
  children: Node[];
}

/**
 * The Packages section of Ecosystem: one entry per package a `platform`
 * versions file declares, entered at its current line. Derived from the
 * versions files rather than declared, so adding a package is adding its
 * versions file. Absent while no package is declared: a folder with no entry
 * would be a dead end in the sidebar.
 *
 * A package's own pages are listed only in the sidebar drawn for one of its
 * lines (`open`), where its entry becomes a folder holding that line's
 * navigation. Everywhere else it is one entry; its lines are moved between
 * with the switcher, like a collection's.
 */
export function packagesSection(
  packages: readonly DocumentedSoftware[] = documentedSoftwareOfKind('platform'),
  open?: OpenPackageLine,
): Node[] {
  // MOCK: Packages is a collection of its own; its sidebar lists every
  // package, the products departing to their collections.
  const products = MOCK_PACKAGES.filter((entry) => entry.kind === 'product');
  return [
    { name: 'Catalog', url: '/packages', type: 'page', icon: resolveIcon('Table') },
    { type: 'separator', name: 'Products' },
    ...products.map((entry): Node => ({
      type: 'page',
      name: entry.name,
      url: `${entry.path}/${getCurrentLine(getDocumentedSoftware(entry.path)!)?.version ?? ''}/`,
    })),
    { type: 'separator', name: 'Platform' },
    ...packages.map((software): Node =>
        open?.software.path === software.path
          ? {
              type: 'folder',
              name: packageName(software),
              index: { type: 'page', name: packageName(software), url: open.index },
              defaultOpen: true,
              children: open.children,
            }
          // MOCK: trailing slash, like `intoCollection`, so the catalog never
          // claims a package page: the package's own root does.
          : { type: 'page', name: packageName(software), url: `${lineIndexUrl(software.path, getCurrentLine(software)!)}/` },
    ),
  ];
}

/**
 * An entry that leaves the site.
 *
 * `external` is what makes it render as a plain anchor rather than a
 * client-side navigation, and it is what the sidebar gate reads to skip the
 * entry: no content file can back an address this site does not serve.
 */
function offSite(name: string, url: string, icon: string): Node {
  return { type: 'page', name, url, external: true, icon: resolveIcon(icon) };
}

/**
 * An entry that leads into another collection.
 *
 * The trailing slash is load-bearing. This tree is also what resolves a page's
 * own collection: the roots are searched in declaration order and the first
 * page node whose URL equals the normalized pathname decides which root — and
 * so which sidebar — the page renders under. Ecosystem is declared first, so a
 * node written `/sdk` would win the match for `/sdk` itself and render the
 * SDK's landing page under Ecosystem's sidebar. The search normalizes the
 * pathname it is given but not the URL it reads off the node, which is what
 * makes the slash-carrying form unmatchable. It is also the form the CDN
 * serves and the form Next renders, so nothing about the link degrades.
 *
 * `tests/sidebar-consistency.test.ts` fails if the slash is dropped.
 */
function intoCollection(name: string, url: `/${string}/`, icon: string): Node[] {
  // A product no release has published yet has no pages to depart to.
  if (!isPublished(url.replace(/\/$/, ''))) return [];
  return [{ type: 'page', name, url: throughLatest(url), icon: resolveIcon(icon) }];
}

/**
 * A departure into a versioned collection goes through its `latest` alias:
 * the page carrying it cannot know which line will be current when it is
 * read. `/cli/http-server/` becomes `/cli/latest/http-server/`.
 */
function throughLatest(url: string): string {
  const software = getDocumentedSoftware(url.replace(/\/$/, ''));
  if (software?.kind !== 'product') return url;
  // MOCK: no CDN aliases in the mock; depart to the current line directly.
  return `${software.path}/${getCurrentLine(software)!.version}${url.slice(software.path.length)}`;
}

/**
 * Whether the documented software at `path`, if any, has a published line. A
 * versions file is declared before its software's first release, and the
 * software stays off the site — tab, sidebar, and departures — until a
 * release pins its first line.
 */
function isPublished(path: string): boolean {
  const declared = declaredSoftware().find(
    ({ declaration }) => path === declaration.path || path.startsWith(`${declaration.path}/`),
  );
  return !declared || getDocumentedSoftware(path) !== null;
}

/**
 * Ecosystem maps what QVAC publishes, whether or not this site documents it.
 * Most of its entries are therefore departures — to another collection, or to
 * where the subject is published. Nothing is written here to stand in for a
 * page that lives elsewhere.
 */
function ecosystemChildren(
  packages: readonly DocumentedSoftware[] = documentedSoftwareOfKind('platform'),
  open?: OpenPackageLine,
): Node[] {
  return [
    {
      name: 'Overview',
      url: '/ecosystem',
      type: 'page',
      icon: resolveIcon('House'),
    },
    offSite('Our vision', 'https://qvac.tether.io/vision', 'Telescope'),
    {
      type: 'separator',
      name: 'Products',
    },
    ...intoCollection('SDK', '/sdk/', 'Code'),
    ...intoCollection('CLI', '/cli/', 'Terminal'),
    ...intoCollection('Model provider', '/cli/http-server/connection/', 'Server'),
    ...intoCollection('RAG', '/rag/', 'ScanSearch'),
    offSite('Assistant app', 'https://qv.ac', 'MonitorPlay'),
    {
      type: 'separator',
      name: 'Platform',
    },
    offSite('Fabric', 'https://qvac.tether.io/products/fabric', 'Layers'),
    {
      name: 'Addons',
      type: 'folder',
      icon: resolveIcon('Blocks'),
      index: { type: 'page', name: 'Addons', url: '/ecosystem/addons' },
      children: [
        { name: 'llm-llamacpp', url: '/ecosystem/addons/llm-llamacpp', type: 'page' },
        { name: 'embed-llamacpp', url: '/ecosystem/addons/embed-llamacpp', type: 'page' },
        { name: 'translation-nmtcpp', url: '/ecosystem/addons/translation-nmtcpp', type: 'page' },
        { name: 'transcription-whispercpp', url: '/ecosystem/addons/transcription-whispercpp', type: 'page' },
        { name: 'asr-ggml', url: '/ecosystem/addons/asr-ggml', type: 'page' },
        { name: 'tts-ggml', url: '/ecosystem/addons/tts-ggml', type: 'page' },
        { name: 'audiogen-ggml', url: '/ecosystem/addons/audiogen-ggml', type: 'page' },
        { name: 'diffusion-cpp', url: '/ecosystem/addons/diffusion-cpp', type: 'page' },
      ],
    },
    {
      type: 'separator',
      name: 'Research',
    },
    offSite('Psy family models', 'https://qvac.tether.io/products/models', 'Brain'),
    offSite('Genesis datasets', 'https://qvac.tether.io/products/genesis', 'Database'),
  ];
}

/**
 * Resources holds what supports the products without documenting a release of
 * one: how to consume this site programmatically, how to build on a given
 * platform, what has already been built, and what to do when something will
 * not start. None of it varies by release, which is why it sits here in one
 * copy rather than in each line.
 *
 * What this site does not host is reached from here too, grouped by subject
 * rather than by where it is published: the recipes on the main website teach
 * building on a platform, so they sit among the tutorials, while sample
 * projects and the articles behind them belong to no group of their own and
 * are collected under Miscellaneous. All of them are named in the navigation
 * rather than left to the collection's index, because a reader looking for
 * what to build next is browsing, not reading the overview.
 */
const resourcesChildren: Node[] = [
  {
    name: 'Overview',
    url: '/resources',
    type: 'page',
    icon: resolveIcon('DoorOpen'),
  },
  {
    name: 'Docs for AI agents',
    url: '/resources/docs-for-ai-agents',
    type: 'page',
    icon: resolveIcon('Bot'),
  },
  {
    type: 'separator',
    name: 'Tutorials',
  },
  {
    name: 'Build on Electron',
    url: '/resources/tutorials/electron',
    type: 'page',
    icon: resolveIcon('SiElectron'),
  },
  {
    name: 'Build on Expo',
    url: '/resources/tutorials/expo',
    type: 'page',
    icon: resolveIcon('SiExpo'),
  },
  offSite('Recipes', 'https://qvac.tether.io/recipes', 'ChefHat'),
  {
    type: 'separator',
    name: 'Miscellaneous',
  },
  offSite('Sample projects', 'https://github.com/tetherto/qvac-examples', 'Github'),
  offSite('Tech articles', 'https://qvac.tether.io/blog', 'Newspaper'),
  {
    type: 'separator',
    name: 'Help',
  },
  {
    name: 'Troubleshooting',
    url: '/resources/troubleshooting',
    type: 'page',
    icon: resolveIcon('Bug'),
  },
  ...intoCollection('Migrate from the SDK RAG API', '/rag/migration/', 'ScanSearch'),
  offSite('Discord', 'https://discord.com/invite/tetherdev', 'MessageCircle'),
];

interface Collection {
  name: string;
  description: string;
  /** The collection's path, absolute and without a trailing slash. */
  path: `/${string}`;
  /**
   * The sidebar entries, for a collection that declares them here. Left out by
   * a versioned collection, whose lines declare their own in `meta.json`.
   */
  children?: Node[];
}

/**
 * The collections, in the order the collection bar lists them. One descriptor
 * feeds both the bar and the root folders that scope the sidebar, so the two
 * can never list different collections.
 */
const DECLARED_COLLECTIONS: Collection[] = [
  {
    name: 'Ecosystem',
    description: 'Everything QVAC publishes, and the add-ons that extend it',
    path: '/ecosystem',
    children: ecosystemChildren(),
  },
  {
    name: 'SDK',
    description: 'Install, configure, and build with the SDK',
    path: '/sdk',
  },
  {
    name: 'CLI',
    description: 'Install the CLI and use every function of the tool',
    path: '/cli',
  },
  {
    name: 'RAG',
    description: 'Embedded ingestion and retrieval with @qvac/rag',
    path: '/rag',
  },
  // MOCK: the collections the mock adds.
  {
    name: 'Compose',
    description: 'Compose agents, harnesses, and peers into one system',
    path: '/compose',
  },
  {
    name: 'Agents',
    description: 'Build local AI agents with tools, memory, and skills',
    path: '/agents',
  },
  {
    name: 'Harness',
    description: 'Run, observe, and evaluate agents in a controlled harness',
    path: '/harness',
  },
  {
    name: 'Gateway',
    description: 'Serve the QVAC core to a team behind one API',
    path: '/gateway',
  },
  {
    name: 'Packages',
    description: 'Every QVAC package, product and platform, at every version',
    path: '/packages',
    children: packagesSection(),
  },
  // MOCK: the QVAC apps, documented for their users.
  {
    name: 'Apps',
    description: 'The apps QVAC ships for end users',
    path: '/apps',
    children: [
      { name: 'Overview', url: '/apps', type: 'page', icon: resolveIcon('LayoutGrid') },
      { name: 'QV.AC', url: '/apps/qvac', type: 'page', icon: resolveIcon('Bot') },
      { name: 'Dictation', url: '/apps/dictation', type: 'page', icon: resolveIcon('Mic') },
    ],
  },
  {
    name: 'Resources',
    description: 'Tutorials, how-tos, and sample projects',
    path: '/resources',
    children: resourcesChildren,
  },
];

/** The collections the site serves: a product's tab appears with its first published line. */
const COLLECTIONS = DECLARED_COLLECTIONS.filter(
  (collection) => collection.children !== undefined || isPublished(collection.path),
);

/**
 * The children a documentation line declares, read out of the page tree
 * Fumadocs builds from `meta.json`. `folderPath` is relative to
 * `content/docs`, group parentheses included — `sdk/(v0.19)`.
 *
 * A folder's `$id` is that same path, which older Fumadocs prefixed with the
 * root's own id, so both shapes are accepted.
 *
 * Throws when the folder is absent, because the alternative is a collection
 * that renders an empty sidebar: the manifest names a line whose content was
 * never cut, and that should stop the build rather than ship.
 */
export function lineChildren(pageTree: Root, folderPath: string): Node[] {
  const children = folderChildren(pageTree, folderPath);
  if (!children) {
    throw new Error(
      `No content folder at content/docs/${folderPath}. The version manifest ` +
        `declares this line, so either cut it or drop its manifest entry.`,
    );
  }
  return children;
}

/** The children of the folder at `folderPath`, or undefined when the page tree has none. */
function folderChildren(pageTree: Root, folderPath: string): Node[] | undefined {
  const ids = [folderPath, `${pageTree.$id}:${folderPath}`];

  function find(nodes: Node[]): Node[] | undefined {
    for (const node of nodes) {
      if (node.type !== 'folder') continue;
      if (typeof node.$id === 'string' && ids.includes(node.$id)) {
        return node.children;
      }
      const found = find(node.children);
      if (found) return found;
    }
  }

  return find(pageTree.children);
}

/**
 * Where a line is entered: its version segment, the current line's included,
 * since the collection's own path is only an alias. Written slash-less like
 * every other entry declared here, so the sidebar resolves the index page to
 * its line's root. Next renders a link ending in a dotted segment without its
 * slash anyway, and the CDN's `301` restores it.
 */
function lineIndexUrl(basePath: string, line: NavigableLine): string {
  return computeSectionVersionUrl(basePath, line.version).replace(/\/$/, '');
}

/**
 * The root folders a collection contributes: one for an unversioned
 * collection, and one per line for a versioned one. A line needs its own root
 * so that the sidebar beside a page shows that line and no other.
 */
function collectionRoots(collection: Collection, pageTree: Root): Node[] {
  const root = {
    name: collection.name,
    description: collection.description,
    type: 'folder' as const,
    root: true,
  };

  if (collection.children) {
    return [
      {
        ...root,
        index: { type: 'page', name: 'Overview', url: collection.path },
        children: collection.children,
      },
    ];
  }

  const software = getDocumentedSoftware(collection.path);
  if (!software) {
    throw new Error(
      `Collection ${collection.name} declares no children and no manifest ` +
        `entry, so nothing describes its navigation.`,
    );
  }

  const folder = collection.path.slice(1);
  // A preview build materializes the unreleased line too, which needs its own
  // root like any other line.
  const previewBuilt = folderChildren(pageTree, `${folder}/${PREVIEW}`) !== undefined;
  return navigableLines(software, previewBuilt)
    // A shell or an object build holds only some lines; a line it does not
    // render has no pages here and no sidebar to draw.
    .filter((line) => rendersLine(collection.path, line.version))
    .map((line): Node => ({
      ...root,
      index: {
        type: 'page',
        name: 'Overview',
        url: lineIndexUrl(collection.path, line),
      },
      children: lineChildren(pageTree, `${folder}/${line.folder}`),
    }));
}

/**
 * The navigation tree, composed from what this file declares and what the
 * documentation lines declare for themselves.
 *
 * A function, not a constant, because the derived half comes from
 * `source.pageTree` — which the caller holds, keeping this module free of the
 * content layer and testable without it.
 */
/**
 * One root per line of each package, drawing the Ecosystem sidebar with that
 * package open on that line's pages. The sidebar beside a page is the last
 * root folder whose entries name it, and a package's pages are named nowhere
 * else, so without these a reader on a package page would be shown the list
 * of collections instead of Ecosystem.
 */
export function packageRoots(
  pageTree: Root,
  packages: readonly DocumentedSoftware[] = documentedSoftwareOfKind('platform'),
): Node[] {
  // MOCK: a package line is a sub-collection of its own, like a product
  // line: its sidebar lists only its pages, under a link back to the catalog.
  return packages.flatMap((software) => {
    return software.versions
      .filter((line) => rendersLine(software.path, line.version))
      .map((line): Node => {
        const index = lineIndexUrl(software.path, line);
        return {
          type: 'folder',
          root: true,
          name: packageName(software),
          description: software.package,
          index: { type: 'page', name: 'Overview', url: index },
          children: [
            { type: 'page', name: 'All packages', url: '/packages/', icon: resolveIcon('ArrowLeft') },
            { type: 'separator', name: software.package },
            ...lineChildren(pageTree, `${software.path.slice(1)}/${line.folder}`),
          ],
        };
      });
  });
}

export function buildCustomTree(pageTree: Root): Node[] {
  return [
    ...COLLECTIONS.flatMap((collection) =>
      collectionRoots(collection, pageTree),
    ),
    ...packageRoots(pageTree),
  ];
}

/**
 * The collection bar's entries — exactly one per collection, pointing at its
 * current line, however many lines that collection publishes.
 *
 * Passing them explicitly, rather than letting the layout derive them, is what
 * decides a page's collection by URL prefix: a derived tab carries the set of
 * URLs declared under its folder and marks itself active only for those, which
 * leaves any page absent from the tree belonging to no collection at all. A
 * tab without that set falls back to matching the pathname against its own
 * URL, which is what "the page lives under `/sdk`" means here — and it is what
 * keeps one tab active across every line of a versioned collection.
 */
export const collectionTabs = COLLECTIONS.map((collection) => ({
  url: collection.path,
  title: collection.name,
  description: collection.description,
}));

/**
 * The collection bar as rendered. A versioned collection's entry links its
 * `latest` alias, which the shell redirects to the current line, so a page
 * built before a newer line was published still leads to that newer line.
 * The alias matches no page, so the entry is marked active by the pages of
 * this build that lie in the collection instead of by its URL.
 */
export function collectionBarTabs(pageUrls: readonly string[]) {
  return collectionTabs.map((tab) => {
    const software = getDocumentedSoftware(tab.url);
    if (software?.kind !== 'product' || software.path !== tab.url) return tab;
    const normalized = pageUrls.map((url) => url.replace(/\/+$/, '') || '/');
    return {
      ...tab,
      // MOCK: no CDN aliases in the mock; the tab enters the current line.
      url: `${tab.url}/${getCurrentLine(software)!.version}/`,
      urls: new Set(normalized.filter((url) => url === tab.url || url.startsWith(`${tab.url}/`))),
    };
  });
}
