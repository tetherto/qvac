// Owned type surface for the untyped `corestore` and `hyperdb` deps. Only the
// members this package uses are described.

export interface Hypercore {
  // Hypercore's internal state, shared by every session of this core in one
  // storage. Set once ready() resolves.
  core?: object | null
  key?: Uint8Array | null
  ready(): Promise<void>
  close(): Promise<void>
}

export interface Corestore {
  /** The RocksDB column family every core of the store is kept in. */
  readonly storage?: {
    db?: {
      readonly closed?: boolean
      flush?(): Promise<unknown>
      compactRange?(start: null, end: null, options: object): Promise<unknown>
    } | null
  } | null
  /** Set once close() starts, on the root store or on this session. */
  readonly closing?: unknown
  readonly root?: { readonly closing?: unknown } | null
  ready(): Promise<void>
  get(options: { name: string }): Hypercore
}

export interface HyperDBStream<T> extends AsyncIterable<T> {
  toArray(): Promise<T[]>
}

export interface HyperDBReader {
  get<T = unknown>(collection: string, query: object): Promise<T | null>
  find<T = unknown>(
    collection: string,
    query?: object,
    options?: { limit?: number }
  ): HyperDBStream<T>
  close(): Promise<void>
}

export interface HyperDBTransaction extends HyperDBReader {
  insert(collection: string, record: object): Promise<void>
  delete(collection: string, query: object): Promise<void>
  flush(): Promise<void>
}

export interface HyperDBInstance {
  // The core's session; `closing` is set once it, or its Corestore, closes.
  readonly core?: { closing?: unknown; closed?: boolean } | null
  // The Hyperbee the rows live in.
  readonly db?: {
    core?: {
      has(index: number): Promise<boolean>
      clear(start: number, end?: number): Promise<unknown>
    } | null
    clearUnlinked?(): Promise<unknown>
  } | null
  ready(): Promise<void>
  close(): Promise<void>
  snapshot(): HyperDBReader
  exclusiveTransaction(): Promise<HyperDBTransaction>
}
