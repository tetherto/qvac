export interface TTSConfigurationParams {
    [key: string]: string | number | boolean | string[] | number[] | Float32Array | Record<string, string> | undefined;
}
export interface TTSJobData {
    streamOutput?: boolean;
    type: string;
    input: string;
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
    instruct?: string;
    referenceAudio?: string;
    referenceText?: string;
    seconds?: number;
    negativePrompt?: string;
    steps?: number;
    guidance?: number;
    shift?: number;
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
export type TTSOutputCallback = (addon: unknown, event: unknown, data: unknown, error: unknown) => void;
/** getVoiceControls() payload, keyed by tts-cpp's engine names. */
export interface NativeVoiceControls {
    emotions: string[];
    paces: string[];
    engines: Record<string, {
        emotions: string[];
        paces: string[];
    }>;
}
export interface TTSBinding {
    getVoiceControls(): NativeVoiceControls;
    createInstance(owner: TTSInterface, configuration: TTSConfigurationParams, outputCallback: TTSOutputCallback | null): object;
    activate(handle: object | null): Promise<void>;
    runJob(handle: object | null, data: TTSJobData): boolean | void | Promise<boolean | void>;
    loadWeights(handle: object | null, weightsData: TTSWeightData): void;
    cancel(handle: object | null): Promise<void>;
    destroyInstance(handle: object): Promise<void> | void;
    /** The engine's Core ML status JSON, or null (see getCoremlStatus()). */
    getCoremlStatus(handle: object | null): Promise<string | null>;
    /** The prewarm group's result JSON, or null (see coremlPrewarm()). */
    coremlPrewarm(handle: object | null, scope: string, wait: boolean): Promise<string | null>;
}
/** An interface between the Bare addon in C++ and the JS runtime. */
export declare class TTSInterface {
    private readonly _binding;
    private _handle;
    private _state;
    /** coremlPrewarm() calls still running; destroyInstance() waits for them. */
    private readonly _prewarms;
    constructor(binding: TTSBinding, configuration?: TTSConfigurationParams, outputCallback?: TTSOutputCallback | null);
    activate(): Promise<void>;
    runJob(data: TTSJobData): Promise<void>;
    loadWeights(weightsData: TTSWeightData): Promise<void>;
    cancel(): Promise<void>;
    /** Null until the model has loaded and once the instance is released. */
    getCoremlStatus(): Promise<string | null>;
    /**
     * Rejects with FAILED_TO_GET_STATUS until the model has loaded, once the
     * instance is released, when destroyInstance() stops a waiting prewarm,
     * and when the native request fails.
     */
    coremlPrewarm(scope: string, wait: boolean): Promise<string | null>;
    /**
     * Releases the native instance. The native destroy stops a waiting
     * coremlPrewarm(), whose worker owns the model until it returns, so this
     * resolves once every prewarm has settled and the model is gone.
     */
    destroyInstance(): Promise<void>;
    unload(): Promise<void>;
}
