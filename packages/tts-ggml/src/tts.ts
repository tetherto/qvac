import {
  ERR_CODES,
  QvacErrorAddonTTSGgml,
} from "./lib/error";

export interface TTSConfigurationParams {
  [key: string]: string | number | boolean | string[] | number[] | Float32Array | Record<string, string> | undefined;
}

export interface TTSJobData {
  streamOutput?: boolean;
  type: string;
  input: string;
  // Parler per-call voice-description/template fields (siblings of `input`),
  // read by JSAdapter::readParlerDescriptionFields. Ignored by the engines
  // not named here.
  description?: string;
  voiceDescription?: string;
  voice?: string;
  emotion?: string;
  pitch?: string;
  pace?: string;
  expressivity?: string;
  noise?: string;
  reverb?: string;
  quality?: string;
  // Qwen3-TTS reads `voice`, `instruct`, `referenceAudio` and `referenceText`
  // through JSAdapter::readQwen3TtsVoice.
  // CosyVoice3 per-call instruction (sibling of `input`), read by
  // JSAdapter::readVoiceControls with emotion / pace.
  instruct?: string;
  // Audio8 per-call voice cloning (siblings of `input`), read by
  // JSAdapter::readAudio8Voice. Ignored by the engines not named here.
  referenceAudio?: string;
  referenceText?: string;
  // MOSS-SoundEffect per-call generation controls (siblings of `input`), read
  // by JSAdapter::readMossSoundEffectCall. Ignored by other engines.
  seconds?: number;
  negativePrompt?: string;
  steps?: number;
  guidance?: number;
  shift?: number;
  // MOSS-Speech per-call fields (siblings of `input`), read by
  // JSAdapter::readMossSpeechCall. The user turn is already folded into
  // `messages`. Ignored by other engines.
  messages?: Array<{
    role: string;
    text?: string;
    audio?: Int16Array | Float32Array;
    sampleRate?: number;
  }>;
  replyVoice?: Int16Array | Float32Array;
  replyVoiceSampleRate?: number;
  textReply?: boolean;
  maxReplySeconds?: number;
  maxNewTokens?: number;
  greedy?: boolean;
  temperature?: number;
  topP?: number;
  topK?: number;
}

export interface TTSWeightData {
  filename: string;
  chunk: Uint8Array;
  completed: boolean;
}

export type TTSOutputCallback = (
  addon: unknown,
  event: unknown,
  data: unknown,
  error: unknown,
) => void;

/** getVoiceControls() payload, keyed by tts-cpp's engine names. */
export interface NativeVoiceControls {
  emotions: string[];
  paces: string[];
  engines: Record<string, { emotions: string[]; paces: string[] }>;
}

export interface TTSBinding {
  getVoiceControls(): NativeVoiceControls;
  createInstance(
    owner: TTSInterface,
    configuration: TTSConfigurationParams,
    outputCallback: TTSOutputCallback | null,
  ): object;
  activate(handle: object | null): Promise<void>;
  runJob(handle: object | null, data: TTSJobData): boolean | void | Promise<boolean | void>;
  loadWeights(
    handle: object | null,
    weightsData: TTSWeightData,
  ): void;
  cancel(handle: object | null): Promise<void>;
  destroyInstance(handle: object): Promise<void> | void;
  /** The engine's Core ML status JSON, or null (see getCoremlStatus()). */
  getCoremlStatus(handle: object | null): Promise<string | null>;
  /** The prewarm group's result JSON, or null (see coremlPrewarm()). */
  coremlPrewarm(
    handle: object | null,
    scope: string,
    wait: boolean,
  ): Promise<string | null>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

function errorCause(error: unknown): Error {
  return error instanceof Error ? error : new Error(errorMessage(error));
}

/** An interface between the Bare addon in C++ and the JS runtime. */
export class TTSInterface {
  private readonly _binding: TTSBinding;
  private _handle: object | null;

  constructor(
    binding: TTSBinding,
    configuration: TTSConfigurationParams = {},
    outputCallback: TTSOutputCallback | null = null,
  ) {
    this._binding = binding;
    this._handle = this._binding.createInstance(
      this,
      configuration,
      outputCallback,
    );
  }

  async activate(): Promise<void> {
    try {
      await this._binding.activate(this._handle);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_ACTIVATE,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async runJob(data: TTSJobData): Promise<void> {
    try {
      if (await this._binding.runJob(this._handle, data) === false) {
        throw new Error("Native addon rejected the job");
      }
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_APPEND,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- preserves the established promise-returning wrapper API.
  async loadWeights(weightsData: TTSWeightData): Promise<void> {
    try {
      this._binding.loadWeights(this._handle, weightsData);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_LOAD,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async cancel(): Promise<void> {
    try {
      await this._binding.cancel(this._handle);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_CANCEL,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async getCoremlStatus(): Promise<string | null> {
    try {
      return await this._binding.getCoremlStatus(this._handle);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_GET_STATUS,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async coremlPrewarm(scope: string, wait: boolean): Promise<string | null> {
    try {
      return await this._binding.coremlPrewarm(this._handle, scope, wait);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_LOAD,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async destroyInstance(): Promise<void> {
    if (this._handle === null) return;
    try {
      const handle = this._handle;
      this._handle = null;
      await this._binding.destroyInstance(handle);
    } catch (error) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_DESTROY,
        adds: errorMessage(error),
        cause: errorCause(error),
      });
    }
  }

  async unload(): Promise<void> {
    return this.destroyInstance();
  }
}
