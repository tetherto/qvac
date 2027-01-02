// Owned type surface for the untyped `corestore` and `hyperdb` deps. Only the
// members this package uses are described.

/** The part of a Hypercore that the RAG uses. */
export interface Hypercore {
  /**
   * Hypercore's internal state, shared by every session of this core in one
   * storage. Set once ready() resolves.
   */
  core?: object | null
  /** Public key of the core. */
  key?: Uint8Array | null
  /** Opens the core. */
  ready(): Promise<void>
  /** Closes this session of the core. */
  close(): Promise<void>
}

/** The part of a Corestore, from the `corestore` package, that the RAG uses. */
export interface Corestore {
  /** The storage of the store. The RAG needs it only to return disk space after `compact`. */
  readonly storage?: {
    /** The RocksDB column family every core of the store is kept in. */
    db?: {
      /** Whether the storage is closed. */
      readonly closed?: boolean
      /** Writes the rows still in memory to files. */
      flush?(): Promise<unknown>
      /** Rewrites the files without the cleared rows. */
      compactRange?(start: null, end: null, options: object): Promise<unknown>
    } | null
  } | null
  /** Set once close() starts, on the root store or on this session. */
  readonly closing?: unknown
  /** The store this session was opened from. */
  readonly root?: {
    /** Set once close() starts on the root store. */
    readonly closing?: unknown
  } | null
  /** Opens the store. */
  ready(): Promise<void>
  /** Returns the core with this name, and creates it when it doesn't exist. */
  get(options: {
    /** Name of the core. */
    name: string
  }): Hypercore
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
