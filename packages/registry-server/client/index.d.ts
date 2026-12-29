import ReadyResource = require('ready-resource')

export interface LifecycleLogOptions {
  log?: (msg: string) => Promise<void> | void
}

export interface QVACBlobBinding {
  coreKey: Buffer | string
  blockOffset: number
  blockLength: number
  byteOffset: number
  byteLength: number
  sha256: string
}

export interface QVACModelEntry {
  path: string
  source: string
  engine: string
  license: string
  name: string
  sizeBytes: number
  sha256: string
  quantization?: string
  params?: string
  description?: string
  notes?: string
  tags?: string[]
  blobBinding: QVACBlobBinding
  /**
   * Raw GGUF key-value metadata extracted at ingest, serialised as a JSON string.
   *
   * - Only present for GGUF artifacts; absent for other formats and when
   *   extraction failed (e.g. some GGUF v3 files).
   * - Tensor infos are discarded and every `tokenizer.*` key is stripped.
   * - For sharded models only the first shard (`-00001-of-`) is described.
   * - Numeric values that exceeded the safe integer range are stringified.
   */
  ggufMetadata?: string
  /**
   * Points at a weightless description of this artifact: the tensor list an
   * engine's dry-run fitter reads, with none of the weights.
   *
   * - For a GGUF it is a short GGUF holding the tensor list and the settings
   *   without the tokenizer tables; for a safetensors it is the JSON header;
   *   for the `.bin` and `.spm` artifacts of the whisper.cpp, BCI and nmt.cpp
   *   engines it is a GGUF with no data section holding the file's settings,
   *   tensor list and vocabulary sizes.
   * - Present for those formats, every shard of a split model included; absent
   *   for other formats and when it could not be built.
   * - Written to the writer's active blob core, which is not always the one
   *   holding the weights; `downloadBlob` takes the binding directly.
   * - `sha256` covers the description, not the artifact it came from.
   */
  fitBlobBinding?: QVACBlobBinding
}

export interface QVACDownloadedArtifactStream {
  stream: NodeJS.ReadableStream
}

export interface QVACDownloadedArtifactPath {
  path: string
  /** With `linear`: SHA-256 of the written bytes, in lower-case hex. Compare it with the registry's. */
  sha256?: string
}

export type QVACDownloadedArtifact = QVACDownloadedArtifactStream | QVACDownloadedArtifactPath

export interface QVACDownloadResult {
  model: QVACModelEntry
  artifact: QVACDownloadedArtifact
}

export interface QVACDownloadOptions {
  timeout?: number
  peerTimeout?: number
  maxRetries?: number | null
  outputFile?: string
  onProgress?: (progress: {
    downloaded: number
    total: number
    cachedBlocks: number
    totalBlocks: number
  }) => void
  signal?: AbortSignal
  /**
   * With `outputFile`, whether to download blocks from the start of the file to its end
   * (default `false`: in random order), so that it is written and hashed as they arrive.
   * With the blob's `sha256`, blocks also leave the corestore once they are in the file,
   * and the next download with the same file name, in any folder, continues the partial
   * file. A cancel can then delete a different file of that name.
   */
  linear?: boolean
  /** With `outputFile`, whether to clear cached blocks when `signal` aborts (default `true`). With `linear`, also deletes the partial file. Pass `false` to keep them so the download can resume. */
  clearBlocksOnCancel?: boolean | (() => boolean)
  /** Keep the blocks in the corestore after a successful download so the blob can be seeded (default `false`). Announces nothing by itself. */
  keepBlocks?: boolean
}

export interface QVACBlobDownloadOptions {
  timeout?: number
  maxRetries?: number | null
  outputFile?: string
  onProgress?: (progress: {
    downloaded: number
    total: number
    cachedBlocks: number
    totalBlocks: number
  }) => void
  signal?: AbortSignal
  /**
   * With `outputFile`, whether to download blocks from the start of the file to its end
   * (default `false`: in random order), so that it is written and hashed as they arrive.
   * With the blob's `sha256`, blocks also leave the corestore once they are in the file,
   * and the next download with the same file name, in any folder, continues the partial
   * file. A cancel can then delete a different file of that name.
   */
  linear?: boolean
  /** With `outputFile`, whether to clear cached blocks when `signal` aborts (default `true`). With `linear`, also deletes the partial file. Pass `false` to keep them so the download can resume. */
  clearBlocksOnCancel?: boolean | (() => boolean)
  /** Keep the blocks in the corestore after a successful download so the blob can be seeded (default `false`). Announces nothing by itself. */
  keepBlocks?: boolean
}

export interface QVACBlobBlocksDownloadOptions {
  /** Longest wait for the next block, in ms (default 30000). */
  timeout?: number
  maxRetries?: number
  onProgress?: (progress: {
    downloaded: number
    total: number
    cachedBlocks: number
    totalBlocks: number
  }) => void
  signal?: AbortSignal
  /** Whether to clear the blob's blocks when `signal` aborts, also those stored earlier (default `true`). */
  clearBlocksOnCancel?: boolean | (() => boolean)
}

export type QVACBlobRange = Pick<QVACBlobBinding, 'coreKey' | 'blockOffset' | 'blockLength'>

export interface QVACUnseedOptions {
  /** Delete the blob's blocks (default `true`). Kept ones can still be fetched while another blob is seeded. */
  clearBlocks?: boolean
}

export type QVACSeededBlob = QVACBlobRange &
  Partial<QVACBlobBinding> & {
    coreKey: string
    /** Bytes of the blob sent to peers since `seedBlob`. */
    uploadedBytes: number
  }

export interface QVACSeedUpload {
  blobBinding: QVACBlobRange & Partial<QVACBlobBinding> & { coreKey: string }
  /** Bytes of the block just sent. */
  bytes: number
  /** Bytes of the blob sent to peers since `seedBlob`. */
  uploadedBytes: number
}

export interface QVACBlobDownloadResult {
  artifact: QVACDownloadedArtifact & { totalSize: number }
}

export interface QVACRegistryClientOptions {
  storage?: string
  registryCoreKey?: string
  logger?: any
  corestoreOpts?: { wait?: boolean }
  /** Most peers served at once while seeding. Defaults to 32. */
  maxSeedPeers?: number
  /** Whether downloads also dial devices that seed the blob (default `true`). */
  lookupSeeders?: boolean
  swarm?: QVACRegistrySwarmOptions
}

export interface QVACRegistrySwarmOptions {
  /** Most peers to stay connected to (default `8`). */
  maxPeers?: number
  /** Most peer connections attempted at once (default `3`). */
  maxParallel?: number
  /** Most DHT queries in flight during a lookup (default `3`). */
  dhtConcurrency?: number
}

export interface QVACModelQuery {
  gte?: Record<string, any>
  lte?: Record<string, any>
  gt?: Record<string, any>
  lt?: Record<string, any>
}

export interface FindByParams {
  /** Filter by name (partial match, case-insensitive) */
  name?: string
  /** Filter by engine (exact match) */
  engine?: string
  /** Filter by quantization (partial match, case-insensitive) */
  quantization?: string
  /** Include deprecated models (default: false) */
  includeDeprecated?: boolean
}

export interface LifecycleSwarmHandle {
  readonly suspended: boolean
  suspend(opts?: LifecycleLogOptions): Promise<void>
  resume(opts?: LifecycleLogOptions): Promise<void>
}

export interface LifecycleStoreHandle {
  suspend(opts?: LifecycleLogOptions): Promise<void>
  resume(): Promise<void>
}

export class QVACRegistryClient extends ReadyResource {
  constructor(opts?: QVACRegistryClientOptions)

  /** Valid only while the client remains open. Cached handles become stale after close(). */
  readonly corestore: LifecycleStoreHandle | null
  /** Valid only while the client remains open. Cached handles become stale after close(). */
  readonly hyperswarm: LifecycleSwarmHandle | null

  ready(): Promise<void>
  close(): Promise<void>
  suspend(opts?: LifecycleLogOptions): Promise<void>
  resume(opts?: LifecycleLogOptions): Promise<void>

  getModel(path: string, source: string): Promise<QVACModelEntry | null>
  downloadModel(
    path: string,
    source: string,
    options?: QVACDownloadOptions
  ): Promise<QVACDownloadResult>
  downloadBlob(
    blobBinding: QVACBlobBinding,
    options?: QVACBlobDownloadOptions
  ): Promise<QVACBlobDownloadResult>
  /** Deletes a blob's cached blocks, e.g. those a cancelled or failed download kept for resume. */
  clearBlob(
    blobBinding: Pick<QVACBlobBinding, 'coreKey' | 'blockOffset' | 'blockLength'>
  ): Promise<void>

  /**
   * Announces a blob as a server and serves its blocks. Idempotent. Rejects
   * with `BLOB_BLOCKS_MISSING` unless every block is already in the corestore.
   */
  seedBlob<T extends QVACBlobRange>(blobBinding: T): Promise<void>
  /** Stops announcing and serving a blob, then clears its blocks unless `clearBlocks` is `false`. */
  unseedBlob(blobBinding: QVACBlobRange, opts?: QVACUnseedOptions): Promise<void>
  /** The bindings passed to `seedBlob` that are still seeded, with `coreKey` as a z-base-32 string. */
  getSeededBlobs(): QVACSeededBlob[]
  /** Stops announcing and serving every seeded blob; they stay seeded and keep their blocks. */
  pauseSeeding(): Promise<void>
  /** Announces and serves the seeded blobs again. */
  resumeSeeding(): Promise<void>
  readonly seedingPaused: boolean
  /** Emitted for every block of a seeded blob sent to a peer. */
  on(event: 'upload', listener: (upload: QVACSeedUpload) => void): this
  on(event: string | symbol, listener: (...args: any[]) => void): this
  /** Fetches a blob's blocks into the corestore and keeps them, without writing a file. */
  downloadBlobBlocks(
    blobBinding: QVACBlobRange & { byteLength?: number },
    options?: QVACBlobBlocksDownloadOptions
  ): Promise<void>

  findBy(params?: FindByParams): Promise<QVACModelEntry[]>
  findModels(query?: QVACModelQuery): Promise<QVACModelEntry[]>
  findModelsByEngine(query?: QVACModelQuery): Promise<QVACModelEntry[]>
  findModelsByName(query?: QVACModelQuery): Promise<QVACModelEntry[]>
  findModelsByQuantization(query?: QVACModelQuery): Promise<QVACModelEntry[]>
}
