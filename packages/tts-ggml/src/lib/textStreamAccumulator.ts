import {
  countScalars,
  defaultMaxChunkScalars,
} from "./textChunker";

export const DEFAULT_FLUSH_AFTER_MS = 500;

export type SentenceDelimiterPreset =
  | "latin"
  | "cjk"
  | "multilingual";

export interface TextStreamAccumulatorOptions {
  sentenceDelimiter?: RegExp;
  sentenceDelimiterPreset?: SentenceDelimiterPreset;
  maxBufferScalars?: number;
  flushAfterMs?: number;
  language?: string;
  /**
   * Stops the accumulator: the source is no longer pulled, buffered text and
   * the idle flush are dropped, and the stream ends.
   */
  signal?: AbortSignal;
}

type QueueItem =
  | { kind: "chunk"; text: string }
  | { kind: "done" }
  | { kind: "err"; error: unknown };

export function splitGraphemeHead(
  value: string,
  count: number,
): { head: string; rest: string } {
  const graphemes = [...value];
  if (graphemes.length <= count) return { head: value, rest: "" };
  return {
    head: graphemes.slice(0, count).join(""),
    rest: graphemes.slice(count).join(""),
  };
}

export function buildSentenceEndTester(
  options: Pick<
    TextStreamAccumulatorOptions,
    "sentenceDelimiter" | "sentenceDelimiterPreset"
  >,
): (buffer: string) => boolean {
  if (options.sentenceDelimiter instanceof RegExp) {
    const expression = options.sentenceDelimiter;
    return function testCustom(buffer: string): boolean {
      expression.lastIndex = 0;
      return expression.test(buffer);
    };
  }
  const patterns: Record<SentenceDelimiterPreset, RegExp> = {
    latin: /[.!?…]\s*$/u,
    cjk: /[。！？…]\s*$/u,
    multilingual: /(?:[.!?…؟]|[。！？…])\s*$/u,
  };
  const preset =
    options.sentenceDelimiterPreset || "multilingual";
  const expression = patterns[preset] || patterns.multilingual;
  return function testPreset(buffer: string): boolean {
    return expression.test(buffer);
  };
}

export function defaultMaxBufferScalars(language?: string): number {
  return defaultMaxChunkScalars(language);
}

export async function* accumulateTextStream(
  source: AsyncIterable<string>,
  options: TextStreamAccumulatorOptions = {},
): AsyncGenerator<string, void, void> {
  const flushAfterMs =
    options.flushAfterMs ?? DEFAULT_FLUSH_AFTER_MS;
  const defaultMaximum = defaultMaxBufferScalars(options.language);
  const configuredMaximum = Number(options.maxBufferScalars);
  const maxScalars =
    options.maxBufferScalars == null ||
    !Number.isFinite(configuredMaximum) ||
    configuredMaximum <= 0
      ? defaultMaximum
      : configuredMaximum;
  const testEnd = buildSentenceEndTester(options);
  const queue: QueueItem[] = [];
  let notify: (() => void) | null = null;
  let stopped = false;
  let buffer = "";
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const iterator = source[Symbol.asyncIterator]();
  const { signal } = options;

  function clearIdle(): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function wake(): void {
    if (notify) {
      const resolve = notify;
      notify = null;
      resolve();
    }
  }

  /**
   * Ends the stream where it is. The producer pulls nothing more, and the
   * source is asked to close so a live source can release what it holds.
   */
  function stop(): void {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener("abort", stop);
    clearIdle();
    buffer = "";
    queue.length = 0;
    queue.push({ kind: "done" });
    wake();
    if (typeof iterator.return === "function") {
      try {
        void Promise.resolve(iterator.return()).catch(() => {});
      } catch {}
    }
  }

  function push(item: QueueItem): void {
    if (stopped) return;
    queue.push(item);
    wake();
  }

  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });

  void (async function pump(): Promise<void> {
    function armIdle(): void {
      clearIdle();
      idleTimer = setTimeout(() => {
        idleTimer = null;
        const text = buffer.trim();
        if (text) {
          buffer = "";
          push({ kind: "chunk", text });
        }
      }, flushAfterMs);
    }

    try {
      while (!stopped) {
        const next = await iterator.next();
        if (stopped || next.done) break;
        const fragment = next.value;
        clearIdle();
        buffer += String(fragment);
        while (countScalars(buffer) >= maxScalars) {
          const { head, rest } = splitGraphemeHead(
            buffer,
            maxScalars,
          );
          buffer = rest;
          if (head.length > 0) push({ kind: "chunk", text: head });
        }
        if (testEnd(buffer)) {
          const text = buffer.trim();
          buffer = "";
          if (text) push({ kind: "chunk", text });
        }
        armIdle();
      }
      if (stopped) return;
      clearIdle();
      const tail = buffer.trim();
      if (tail) push({ kind: "chunk", text: tail });
      push({ kind: "done" });
      signal?.removeEventListener("abort", stop);
    } catch (error) {
      clearIdle();
      push({ kind: "err", error });
      signal?.removeEventListener("abort", stop);
    }
  })();

  try {
    while (true) {
      while (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
      const item = queue.shift();
      if (!item || item.kind === "done") return;
      if (item.kind === "err") throw item.error;
      yield item.text;
    }
  } finally {
    // The consumer stopped reading (or the stream ended): stop the producer
    // too, so it does not keep pulling and buffering text nobody will read.
    stop();
  }
}
