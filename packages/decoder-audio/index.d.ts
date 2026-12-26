import QvacLogger = require("@qvac/logging");
import { QvacResponse } from "@qvac/infer-base";
/** Output sample formats this decoder can resample to. */
export type AudioFormatName = "s16le" | "f32le";
export interface AudioFormatConfig {
    /** FFmpeg sample format id. Null until `load()` resolves it from `ffmpeg.constants`. */
    format: number | null;
    byteLength: number;
}
export interface SupportedAudioFormats {
    s16le: AudioFormatConfig;
    f32le: AudioFormatConfig;
}
export interface FFmpegDecoderConfig {
    /** Index of the stream to decode (default: the input's best audio stream) */
    streamIndex?: number;
    /** Input audio bitrate (default: 192000) */
    inputBitrate?: number;
    /** Output audio format (default: 's16le') */
    audioFormat?: AudioFormatName;
    /** Output sample rate (default: 16000) */
    sampleRate?: number;
    maxDecodedBytes?: number;
}
export interface FFmpegDecoderRunOptions {
    retainOutput?: boolean;
    waitForConsumer?: () => Promise<void>;
}
export interface FFmpegDecoderConstructorParams {
    config?: FFmpegDecoderConfig;
    logger?: QvacLogger.LoggerInterface | null;
    streamIndex?: number;
    inputBitrate?: number;
    audioFormat?: AudioFormatName;
}
export interface DecoderOutput {
    /** Raw interleaved PCM in the configured output format. */
    outputArray: Buffer;
}
export interface RuntimeStats {
    decodeTimeMs: number;
    inputBytes: number;
    outputBytes: number;
    samplesDecoded: number;
    codecName: string | null;
    inputSampleRate: number;
    outputSampleRate: number;
    audioFormat: AudioFormatName;
}
/** Constructor arguments after defaults have been applied. */
interface ResolvedConfig {
    /** Unset means the input's best audio stream, chosen when a run opens it. */
    streamIndex: number | undefined;
    inputBitrate: number;
    audioFormat: AudioFormatName;
    sampleRate: number;
    maxDecodedBytes: number;
}
/**
 * FFmpeg-based audio decoder (single-threaded)
 */
declare class FFmpegDecoder {
    SUPPORTED_AUDIO_FORMATS: SupportedAudioFormats;
    OUTPUT_CHANNEL_LAYOUT: number | null;
    config: ResolvedConfig;
    logger: QvacLogger;
    isLoaded: boolean;
    /**
     * @deprecated Always 0. FFmpeg removes each codec's encoder delay (the Opus
     * pre-skip, the MP3 and AAC priming samples) itself, so the decoder trims
     * nothing else.
     */
    samplesSkipped: number;
    /**
     * @deprecated Always 0. See `samplesSkipped`.
     */
    totalSkipSamples: number;
    private readonly _job;
    private _runtimeStats;
    private _activeRun;
    /**
     * Creates an instance of FFmpegDecoder.
     * @param params - Configuration options. Top-level `streamIndex`, `inputBitrate`
     *   and `audioFormat` act as fallbacks for the matching `config` fields.
     */
    constructor({ config, logger, streamIndex, inputBitrate, audioFormat, }?: FFmpegDecoderConstructorParams);
    /**
     * Resets the runtime stats
     */
    private _newStats;
    private _resetStats;
    /**
     * Get the current runtime stats
     * @returns Current runtime stats
     */
    runtimeStats(): RuntimeStats;
    /**
     * Load and initialize the decoder
     */
    load(): Promise<void>;
    /**
     * Unload the decoder and clean up resources
     */
    unload(): Promise<void>;
    /**
     * Run the decoder on an audio stream
     * @param audioStream - Input audio stream
     * @returns Response with decoded audio
     */
    run(audioStream: AsyncIterable<Buffer>, options?: FFmpegDecoderRunOptions): QvacResponse<DecoderOutput>;
    private _clearRun;
    private _cancelCurrent;
    private _getBufferSize;
    private _emitDecodedChunk;
    /**
     * Resolves the output constants populated by `load()`. Unreachable before
     * `load()` succeeds, since every caller sits behind the `isLoaded` guard.
     */
    private _resolveOutputFormat;
    private _processFrame;
    private _processPacket;
    private _processFFmpegStream;
    private _collectStreamData;
    private _processStream;
}
export { FFmpegDecoder };
