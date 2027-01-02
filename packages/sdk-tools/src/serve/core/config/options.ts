/**
 * The options of `serve` as a person writes them in `qvac.config.*`. The
 * documentation is generated from these comments. The server still validates
 * each value when it reads the file.
 */
import type { RawModelEntry } from '@/serve/core/config/models'

export interface CorsOptions {
  /**
   * Exact HTTP(S) origins that browsers can call the server from, such as
   * `https://app.example.com`. A value has no credentials, path, query or
   * fragment, and `*` is not accepted. One or more origins enable CORS. The
   * values of `--cors-origin` are added to this list.
   * @default []
   */
  origins?: string[]
}

/** When and how the server loads a model that is not in memory. */
export interface LoadOptions {
  /**
   * Whether a request can load a model. When `false`, a model that is not
   * loaded answers `503 model_not_loaded`, and only the preloaded ones serve.
   * CLI: `--no-lazy-load`.
   * @default true
   */
  lazy?: boolean
  /**
   * The most models that load at the same time. `1` bounds the memory that
   * loads use. CLI: `--load-concurrency`.
   * @default 1
   */
  concurrency?: number
  /**
   * The longest load of a model, in milliseconds. A load that passes it is
   * cancelled, and the request gets `503 model_load_timeout`. `null` sets no
   * limit. CLI: `--load-timeout`.
   * @default null
   */
  timeoutMs?: number | null
  /**
   * Whether a client that disconnects cancels the load that it started, when no
   * other request waits for the same load. CLI:
   * `--no-cancel-load-on-disconnect`.
   * @default true
   */
  cancelOnDisconnect?: boolean
}

/** The options that the server reads itself. Each extension declares its own. */
export interface CoreServeOptions {
  /**
   * The models that the server offers. Each key is an alias, which clients send
   * in the field `model` of a request. Each value is the name of a model
   * constant of the SDK, such as `QWEN3_600M_INST_Q4`, or an object.
   */
  models?: Record<string, RawModelEntry>
  /**
   * The origin that clients reach the server at, such as
   * `https://api.example.com`. It starts with `http://` or `https://`. Images
   * with `response_format=url` need it. CLI: `--public-base-url`, which replaces
   * this value.
   */
  publicBaseUrl?: string
  /** The browser origins that can make cross-origin requests. */
  cors?: CorsOptions
  /**
   * Hostnames accepted in the header `Host`, besides loopback names, IP
   * addresses, the host that the server binds to and the host of
   * `publicBaseUrl`. `.example.com` also covers its subdomains. `true` accepts
   * any host, and turns off the protection against DNS rebinding. The values of
   * `--allowed-host` are added to this list.
   * @default []
   */
  allowedHosts?: string[] | true
  /**
   * Whether the admin endpoints answer: runtime suspend and resume, invocation
   * of a plugin, BCI transcription and fine-tuning jobs. When `false`, they
   * answer `403 admin_disabled`. Off loopback, the server also needs an API key.
   * CLI: `--enable-admin`.
   * @default false
   */
  enableAdmin?: boolean
  /** When and how a model is loaded on demand. */
  load?: LoadOptions
}
