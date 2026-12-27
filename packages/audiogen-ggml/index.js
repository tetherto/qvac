"use strict";
// @qvac/audiogen-ggml
//
// Audio generation (music) addon for qvac, ggml backend. Text prompt in ->
// stereo audio out, powered by the ACE-Step engine in audiogen-cpp
// (text-encoder + LM + DiT + VAE), compiled natively per-platform and linked
// via vcpkg — same shape as @qvac/tts-ggml.
//
// The high-level `AudioGen` class implements the shared qvac addon contract:
// `load()` once, then `run()` returns a `@qvac/infer-base` `QvacResponse` that
// streams the engine's output (progress ticks + one interleaved-Int16 PCM
// chunk) and resolves with the run stats.
Object.defineProperty(exports, "__esModule", { value: true });
exports.RepaintMode = exports.AudioEditOperationType = exports.QvacErrorAudioGen = exports.ERR_CODES = exports.ERR_CODE_RANGE = exports.assessFit = exports.OUTPUT_FORMATS = exports.pcmToWav = exports.encodePcm = exports.allRegistryPaths = exports.resolveDitModelPath = exports.modelSources = exports.modelManifest = exports.modelFilenames = exports.registryPath = exports.ditFilename = exports.ditVariants = exports.DEFAULT_DIT_VARIANT = exports.DIT_VARIANTS = exports.FIXED_MODELS = exports.REGISTRY_PREFIX = exports.REGISTRY_SOURCE = exports.AudioGen = exports.AudioEditSession = exports.AUDIOGEN_GPU_FALLBACK_REASONS = exports.AUDIOGEN_BACKEND_NAMES = exports.MINIMAX_DEFAULT_MAX_FRAMES = exports.MINIMAX_FRAMES_PER_SECOND = exports.ENGINE_MINIMAX = exports.ENGINE_ACESTEP = void 0;
exports.audiogenBackendName = audiogenBackendName;
exports.audiogenGpuFallbackReason = audiogenGpuFallbackReason;
exports.detectEngineType = detectEngineType;
const infer_base_1 = require("@qvac/infer-base");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- @qvac/logging exposes a CommonJS export-assignment shape.
const QvacLogger = require("@qvac/logging");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- bare-os is a CommonJS module.
const os = require("bare-os");
const audiogen_1 = require("./audiogen");
const models_1 = require("./models");
const audio_format_1 = require("./lib/audio-format");
const error_1 = require("./error");
const coreml_1 = require("./lib/coreml");
exports.ENGINE_ACESTEP = 'acestep';
exports.ENGINE_MINIMAX = 'minimax';
const SUPPORTED_ENGINES = [exports.ENGINE_ACESTEP, exports.ENGINE_MINIMAX];
exports.MINIMAX_FRAMES_PER_SECOND = 25;
exports.MINIMAX_DEFAULT_MAX_FRAMES = 300;
const MINIMAX_MIN_FRAMES = 1;
const MAX_INFERENCE_STEPS = 1000;
const INT32_MAX = 2147483647;
const FLOAT32_MAX = 3.4028234663852886e38;
const FLOAT32_MIN_POSITIVE = 1.401298464324817e-45;
const MINIMAX_DEVICES = ['cpu', 'gpu', 'auto'];
const MINIMAX_COREML_COMPUTE_UNITS = [
    'CPU_ONLY',
    'CPU_AND_GPU',
    'CPU_AND_NE',
    'ALL'
];
/** `AudiogenStats.backendId` codes, named. Codes match @qvac/tts-ggml. */
exports.AUDIOGEN_BACKEND_NAMES = {
    0: 'cpu',
    1: 'metal',
    2: 'cuda',
    3: 'vulkan',
    4: 'opencl',
    5: 'webgpu',
    99: 'other'
};
/** `undefined` for an unset or unrecognised id, never a guessed name. */
function audiogenBackendName(backendId) {
    if (backendId === undefined)
        return undefined;
    return exports.AUDIOGEN_BACKEND_NAMES[backendId];
}
/**
 * `AudiogenStats.gpuFallbackReason` codes, named. Codes match
 * `tts_cpp::GpuFallbackReason` in the engine.
 */
exports.AUDIOGEN_GPU_FALLBACK_REASONS = {
    0: 'none',
    1: 'not-requested',
    2: 'no-devices',
    3: 'init-failed'
};
/** `undefined` for an unset or unrecognised code, never a guessed reason. */
function audiogenGpuFallbackReason(code) {
    if (code === undefined)
        return undefined;
    return exports.AUDIOGEN_GPU_FALLBACK_REASONS[code];
}
function asNativeData(data) {
    if (typeof data !== 'object' || data === null)
        return null;
    // `object` is assignable to NativeAudiogenData (every field is optional); the
    // per-field `typeof` guards below do the real runtime narrowing.
    return data;
}
// The native config parser `static_cast<int>`s these numbers, and casting
// NaN/Infinity to an integer is undefined behavior. Reject non-finite (and
// non-integer, where required) values on the JS side with a clear error before
// they ever reach C++.
function requireFiniteNumber(value, name, integer = false) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw invalidInput(`${name} must be a finite number, got ${value}`);
    }
    if (integer && !Number.isInteger(value)) {
        throw invalidInput(`${name} must be an integer, got ${value}`);
    }
    return value;
}
function optionalFiniteNumber(value, name, integer = false) {
    return value === undefined ? undefined : requireFiniteNumber(value, name, integer);
}
function requireSafeInteger(value, name) {
    requireFiniteNumber(value, name, true);
    if (!Number.isSafeInteger(value)) {
        throw invalidInput(`${name} must be a safe integer, got ${value}`);
    }
    return value;
}
function optionalFloat32(value, name) {
    if (value === undefined)
        return undefined;
    requireFiniteNumber(value, name);
    if (Math.abs(value) > FLOAT32_MAX) {
        throw invalidInput(`${name} must be within the float32 range, got ${value}`);
    }
    return value;
}
function optionalBoolean(value, name) {
    if (value !== undefined && typeof value !== 'boolean') {
        throw invalidInput(`${name} must be a boolean`);
    }
    return value;
}
function optionalString(value, name) {
    if (value !== undefined && typeof value !== 'string') {
        throw invalidInput(`${name} must be a string`);
    }
    return value;
}
function requireInferenceSteps(value, name = 'inferenceSteps') {
    const steps = requireSafeInteger(value, name);
    if (steps < 0 || steps > MAX_INFERENCE_STEPS) {
        throw invalidInput(`${name} must be between 0 and ${MAX_INFERENCE_STEPS}`);
    }
    return steps;
}
// ACE-Step DiT timestep shift; 0 = auto (turbo 3.0, base/sft 1.0). A positive
// value that rounds to a float32 zero would silently select auto instead.
function requireAcestepShift(value, name = 'shift') {
    const shift = requireFiniteNumber(value, name);
    if (shift < 0 || shift > FLOAT32_MAX || (shift > 0 && shift < FLOAT32_MIN_POSITIVE)) {
        throw invalidInput(`${name} must be 0 or a positive float32 value`);
    }
    return shift;
}
function requireNonNegativeInt32(value, name) {
    const integer = requireSafeInteger(value, name);
    if (integer < 0 || integer > INT32_MAX) {
        throw invalidInput(`${name} must be between 0 and ${INT32_MAX}`);
    }
    return integer;
}
function requireMinimaxCfgScale(value) {
    const scale = requireFiniteNumber(value, 'cfgScale');
    if (scale < 0 || scale > FLOAT32_MAX || (scale > 0 && scale < FLOAT32_MIN_POSITIVE)) {
        throw invalidInput('cfgScale must be 0 or a positive float32 value');
    }
    return scale;
}
const GENERATE_TASK_TYPES = new Set(['text2music', 'cover', 'cover-nofsq', 'lego']);
const LEGO_TRACKS = new Set([
    'vocals',
    'backing_vocals',
    'drums',
    'bass',
    'guitar',
    'keyboard',
    'percussion',
    'strings',
    'synth',
    'fx',
    'brass',
    'woodwinds'
]);
const AUDIO_LATENT_RATE = 25;
const LATENT_FRAME_SECONDS = 1 / AUDIO_LATENT_RATE;
const REPAINT_RANGE_EPSILON_SECONDS = 1e-5;
const FLOW_EDIT_TURBO_VARIANTS = 'turbo-q4, turbo-q8';
function optionalTaskType(value) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || !GENERATE_TASK_TYPES.has(value)) {
        throw invalidInput('taskType must be one of text2music|cover|cover-nofsq|lego');
    }
    return value;
}
function requireFinitePcm(value, name) {
    for (const sample of value) {
        if (!Number.isFinite(sample)) {
            throw invalidInput(`${name} must contain only finite samples`);
        }
    }
}
function requireNormalizedPcm(value, name) {
    for (const sample of value) {
        if (!Number.isFinite(sample) || sample < -1 || sample > 1) {
            throw invalidInput(`${name} must contain finite samples in [-1, 1]`);
        }
    }
}
function int16ToNormalizedFloat32(pcm) {
    const converted = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; ++i) {
        const sample = pcm[i];
        converted[i] = sample < 0 ? sample / 32768 : sample / 32767;
    }
    return converted;
}
function isSftDit(ditVariant, ditModelPath) {
    if (ditVariant === 'sft')
        return true;
    if (ditModelPath === undefined)
        return false;
    const file = ditModelPath.split(/[/\\]/).pop() ?? '';
    return /(?:^|[^a-z])sft(?:[^a-z]|$)/i.test(file.replace(/\.gguf$/i, ''));
}
function sourceDurationSeconds(source) {
    return source.pcm.length / source.channels / source.sampleRate;
}
function requireRepaintRange(source, start, end) {
    const duration = sourceDurationSeconds(source);
    const resolvedEnd = end === -1 ? duration : end;
    if (start > duration + REPAINT_RANGE_EPSILON_SECONDS) {
        throw invalidInput('repaint.start must be within the source duration');
    }
    if (end !== -1 && end > duration + REPAINT_RANGE_EPSILON_SECONDS) {
        throw invalidInput('repaint.end must be within the source duration');
    }
    if (resolvedEnd - start < LATENT_FRAME_SECONDS - REPAINT_RANGE_EPSILON_SECONDS) {
        throw invalidInput('repaint range must span at least one latent frame');
    }
}
function optionalStereoPcm(value, name) {
    if (value === undefined)
        return undefined;
    if (!(value instanceof Float32Array)) {
        throw invalidInput(`${name} must be a Float32Array`);
    }
    if ((value.length & 1) !== 0) {
        throw invalidInput(`${name} must be interleaved stereo`);
    }
    requireFinitePcm(value, name);
    return value;
}
function requireEditSource(source) {
    if (typeof source !== 'object' || source === null) {
        throw invalidInput('edit source must be an audio source object');
    }
    if (source.sampleRate !== 48000) {
        throw invalidInput(`edit source sampleRate must be 48000, got ${source.sampleRate}`);
    }
    if (source.channels !== 2) {
        throw invalidInput(`edit source channels must be 2, got ${source.channels}`);
    }
    if (!(source.pcm instanceof Float32Array) && !(source.pcm instanceof Int16Array)) {
        throw invalidInput('edit source pcm must be a Float32Array or Int16Array');
    }
    if (source.pcm.length === 0) {
        throw invalidInput('edit source pcm must not be empty');
    }
    if ((source.pcm.length & 1) !== 0) {
        throw invalidInput('edit source pcm must be interleaved stereo');
    }
    if (source.pcm instanceof Float32Array) {
        requireNormalizedPcm(source.pcm, 'edit source pcm');
        return source.pcm;
    }
    return int16ToNormalizedFloat32(source.pcm);
}
function requirePrompt(prompt, name) {
    if (typeof prompt !== 'object' || prompt === null) {
        throw invalidInput(`${name} must be an object`);
    }
    if (typeof prompt.caption !== 'string' || prompt.caption.trim().length === 0) {
        throw invalidInput(`${name}.caption must be a non-empty string`);
    }
    if (prompt.lyrics !== undefined && typeof prompt.lyrics !== 'string') {
        throw invalidInput(`${name}.lyrics must be a string`);
    }
    return prompt;
}
function isCoverTask(taskType) {
    return taskType === 'cover' || taskType === 'cover-nofsq';
}
function taskRequiresSourceAudio(taskType) {
    return isCoverTask(taskType) || taskType === 'lego';
}
function invalidInput(message) {
    return new error_1.QvacErrorAudioGen({ code: error_1.ERR_CODES.INVALID_INPUT, adds: message });
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
const ACESTEP_FILE_KEYS = [
    'textEncModel',
    'ditModel',
    'ditVariant',
    'vaeModel'
];
const ACESTEP_GENERATE_KEYS = [
    'vocalLanguage',
    'bpm',
    'keyscale',
    'timesignature',
    'augmentCaptionWithMetadata',
    'lmTemperature',
    'lmTopP',
    'lmTopK',
    'lmCfgScale',
    'lmPhase1',
    'dcwEnabled',
    'dcwScaler',
    'dcwHighScaler',
    'audioCodes',
    'referenceAudio',
    'sourceAudio',
    'taskType',
    'track',
    'guidanceScale',
    'audioCoverStrength',
    'coverNoiseStrength',
    'generateLrc',
    'computeQualityScore',
    'rewriteQuery',
    'shift'
];
function hasAnyFile(files, keys) {
    return keys.some((key) => files[key] !== undefined);
}
function quoteEngine(engine) {
    return `'${engine}'`;
}
function supportedEnginesMessage() {
    return SUPPORTED_ENGINES.map(quoteEngine).join(' or ');
}
function validateEngineType(engine) {
    if (engine !== undefined && !SUPPORTED_ENGINES.includes(engine)) {
        throw invalidInput(`engine must be ${supportedEnginesMessage()}`);
    }
}
function detectEngineType(files = {}, explicitEngine) {
    validateEngineType(explicitEngine);
    if (explicitEngine !== undefined)
        return explicitEngine;
    if (files.synthModel !== undefined)
        return exports.ENGINE_MINIMAX;
    return exports.ENGINE_ACESTEP;
}
function validateMinimaxFiles(files) {
    if (hasAnyFile(files, ACESTEP_FILE_KEYS)) {
        throw invalidInput('MiniMax does not accept ACE-Step text encoder, DiT, or VAE files');
    }
    const hasDirectory = typeof files.modelDir === 'string' && files.modelDir.length > 0;
    const hasPair = typeof files.lmModel === 'string' &&
        files.lmModel.length > 0 &&
        typeof files.synthModel === 'string' &&
        files.synthModel.length > 0;
    if (!hasDirectory && !hasPair) {
        throw invalidInput('MiniMax requires modelDir or both lmModel and synthModel');
    }
}
function validateAcestepOptions(files, config) {
    if (files.synthModel !== undefined) {
        throw invalidInput('ACE-Step does not accept synthModel');
    }
    if (config.cfgScale !== undefined) {
        throw invalidInput('ACE-Step does not accept cfgScale');
    }
    if (config.device !== undefined) {
        throw invalidInput('ACE-Step does not accept device (use useGPU and nGpuLayers)');
    }
    validateRuntimeStrings(config);
    if (config.coremlConditionerPath !== undefined || config.coremlProfileDir !== undefined) {
        throw invalidInput('coremlConditionerPath and coremlProfileDir are MiniMax-only options');
    }
}
/** The VAE decoder's native Core ML options; see `resolveCoremlOptions`. */
function resolveAcestepCoreml(config) {
    try {
        return (0, coreml_1.resolveCoremlOptions)(config);
    }
    catch (error) {
        throw invalidInput(errorMessage(error));
    }
}
function validateRuntimeStrings(config) {
    for (const key of ['backend', 'lmBackend', 'dumpStagesDir', 'coremlConditionerPath']) {
        const value = config[key];
        if (value !== undefined && (typeof value !== 'string' || value.includes('\0'))) {
            throw invalidInput(`${key} must be a string without NUL characters`);
        }
    }
}
function validateMinimaxCoreMLConfig(config) {
    if (config.coremlProfileDir === undefined && config.coremlComputeUnits === undefined)
        return;
    if (typeof config.coremlProfileDir !== 'string' ||
        config.coremlProfileDir.length === 0 ||
        config.coremlProfileDir.includes('\0') ||
        typeof config.coremlComputeUnits !== 'string' ||
        !MINIMAX_COREML_COMPUTE_UNITS.includes(config.coremlComputeUnits)) {
        throw invalidInput('MiniMax Core ML requires coremlProfileDir and coremlComputeUnits (CPU_ONLY, CPU_AND_GPU, CPU_AND_NE or ALL)');
    }
    if (os.platform() !== 'darwin') {
        throw invalidInput('MiniMax Core ML requires macOS 15 or later');
    }
}
function validateMinimaxConfig(config) {
    validateRuntimeStrings(config);
    const acestepKey = (0, coreml_1.firstAcestepOnlyCoremlKey)(config);
    if (acestepKey !== undefined) {
        throw invalidInput(`${acestepKey} is an ACE-Step option (MiniMax takes coremlProfileDir, coremlComputeUnits and coremlConditionerPath)`);
    }
    if (config.backend !== undefined ||
        config.lmBackend !== undefined ||
        config.dumpStagesDir !== undefined) {
        throw invalidInput('MiniMax does not accept backend, lmBackend or dumpStagesDir');
    }
    validateMinimaxCoreMLConfig(config);
    if (config.useGPU !== undefined && typeof config.useGPU !== 'boolean') {
        throw invalidInput('useGPU must be a boolean');
    }
    if (config.shift !== undefined || config.nGpuLayers !== undefined) {
        throw invalidInput('MiniMax does not accept shift or nGpuLayers');
    }
    if (config.device !== undefined) {
        if (typeof config.device !== 'string' || !MINIMAX_DEVICES.includes(config.device)) {
            throw invalidInput("device must be 'cpu', 'gpu' or 'auto'");
        }
        if (config.useGPU !== undefined) {
            throw invalidInput('MiniMax accepts either useGPU or device, not both');
        }
    }
}
function assertNoAcestepGenerateOptions(options) {
    for (const key of ACESTEP_GENERATE_KEYS) {
        if (options[key] !== undefined) {
            throw invalidInput(`MiniMax does not accept ${key}`);
        }
    }
}
function assertNoMinimaxGenerateOptions(options) {
    if (options.maxFrames !== undefined || options.cfgScale !== undefined) {
        throw invalidInput('ACE-Step does not accept maxFrames or cfgScale per run');
    }
}
function resolveMinimaxMaxFrames(options) {
    if (options.maxFrames !== undefined && options.duration !== undefined) {
        throw invalidInput('MiniMax accepts either maxFrames or duration, not both');
    }
    if (options.maxFrames !== undefined) {
        const frames = requireSafeInteger(options.maxFrames, 'maxFrames');
        if (frames < MINIMAX_MIN_FRAMES)
            throw invalidInput('maxFrames must be at least 1');
        return frames;
    }
    if (options.duration !== undefined) {
        const duration = requireFiniteNumber(options.duration, 'duration');
        if (duration <= 0)
            throw invalidInput('duration must be greater than 0');
        const frames = Math.max(MINIMAX_MIN_FRAMES, Math.round(duration * exports.MINIMAX_FRAMES_PER_SECOND));
        return requireSafeInteger(frames, 'duration-derived maxFrames');
    }
    return exports.MINIMAX_DEFAULT_MAX_FRAMES;
}
function isMobilePlatform() {
    const platform = os.platform();
    return platform === 'android' || platform === 'ios';
}
/** One validation for the options both paths hand the engine; `prefix` names the path. */
function requireAcestepSharedOptions(options, prefix = '') {
    const key = (name) => `${prefix}${name}`;
    return {
        seed: options.seed === undefined ? undefined : requireSafeInteger(options.seed, key('seed')),
        vocalLanguage: optionalString(options.vocalLanguage, key('vocalLanguage')),
        bpm: options.bpm === undefined ? undefined : requireNonNegativeInt32(options.bpm, key('bpm')),
        keyscale: optionalString(options.keyscale, key('keyscale')),
        timesignature: optionalString(options.timesignature, key('timesignature')),
        augmentCaptionWithMetadata: optionalBoolean(options.augmentCaptionWithMetadata, key('augmentCaptionWithMetadata')),
        dcwEnabled: optionalBoolean(options.dcwEnabled, key('dcwEnabled')),
        dcwScaler: optionalFloat32(options.dcwScaler, key('dcwScaler')),
        dcwHighScaler: optionalFloat32(options.dcwHighScaler, key('dcwHighScaler')),
        inferenceSteps: options.inferenceSteps === undefined
            ? undefined
            : requireInferenceSteps(options.inferenceSteps, key('inferenceSteps')),
        shift: options.shift === undefined ? undefined : requireAcestepShift(options.shift, key('shift'))
    };
}
function requireEditRunOptions(options) {
    return {
        ...requireAcestepSharedOptions(options, 'edit.'),
        referenceAudio: optionalStereoPcm(options.referenceAudio, 'edit.referenceAudio')
    };
}
/**
 * Fluent, ordered edit pipeline. Every call appends one operation; operations
 * may be repeated in any order before the session is submitted with `run()`.
 */
class AudioEditSession {
    _source;
    _runner;
    _allowFlowEdit;
    _operations = [];
    _started = false;
    constructor(_source, _runner, _allowFlowEdit) {
        this._source = _source;
        this._runner = _runner;
        this._allowFlowEdit = _allowFlowEdit;
    }
    /** Append a Flow-Edit operation. v1 supports turbo DiT only. */
    flowEdit(options) {
        if (this._started)
            throw invalidInput('cannot modify an edit session after run()');
        if (!this._allowFlowEdit) {
            throw invalidInput(`flowEdit is supported on turbo DiT variants only (${FLOW_EDIT_TURBO_VARIANTS})`);
        }
        if (typeof options !== 'object' || options === null) {
            throw invalidInput('flowEdit options must be an object');
        }
        const from = requirePrompt(options.from, 'flowEdit.from');
        const to = requirePrompt(options.to, 'flowEdit.to');
        const nMin = requireFiniteNumber(options.nMin ?? 0, 'flowEdit.nMin');
        const nMax = requireFiniteNumber(options.nMax ?? 1, 'flowEdit.nMax');
        const nAvg = requireFiniteNumber(options.nAvg ?? 1, 'flowEdit.nAvg', true);
        if (nMin < 0 || nMax > 1 || nMin > nMax) {
            throw invalidInput('flowEdit requires 0 <= nMin <= nMax <= 1');
        }
        if (nAvg < 1)
            throw invalidInput('flowEdit.nAvg must be at least 1');
        this._operations.push({
            type: audiogen_1.AudioEditOperationType.FlowEdit,
            sourceCaption: from.caption,
            sourceLyrics: from.lyrics ?? '[Instrumental]',
            targetCaption: to.caption,
            targetLyrics: to.lyrics ?? '[Instrumental]',
            nMin,
            nMax,
            nAvg
        });
        return this;
    }
    /** Alias for `flowEdit()` so `.edit().repaint().edit()` reads naturally. */
    edit(options) {
        return this.flowEdit(options);
    }
    /** Append a timeline Repaint operation. */
    repaint(options) {
        if (this._started)
            throw invalidInput('cannot modify an edit session after run()');
        const prompt = requirePrompt(options, 'repaint');
        const start = requireFiniteNumber(options.start, 'repaint.start');
        const end = optionalFiniteNumber(options.end, 'repaint.end') ?? -1;
        const mode = options.mode ?? audiogen_1.RepaintMode.Balanced;
        const strength = requireFiniteNumber(options.strength ?? 0.5, 'repaint.strength');
        if (start < 0)
            throw invalidInput('repaint.start must be non-negative');
        if (end !== -1 && end <= start) {
            throw invalidInput('repaint.end must be greater than repaint.start');
        }
        requireRepaintRange(this._source, start, end);
        if (!Object.values(audiogen_1.RepaintMode).includes(mode)) {
            throw invalidInput('repaint.mode must be conservative|balanced|aggressive');
        }
        if (strength < 0 || strength > 1) {
            throw invalidInput('repaint.strength must be between 0 and 1');
        }
        this._operations.push({
            type: audiogen_1.AudioEditOperationType.Repaint,
            caption: prompt.caption,
            lyrics: prompt.lyrics ?? '[Instrumental]',
            start,
            end,
            mode,
            strength
        });
        return this;
    }
    async run(options = {}) {
        if (this._started)
            throw invalidInput('edit session run() may only be called once');
        if (this._operations.length === 0) {
            throw invalidInput('edit session requires at least one edit or repaint operation');
        }
        if (typeof options !== 'object' || options === null) {
            throw invalidInput('edit session run options must be an object');
        }
        const runOptions = requireEditRunOptions(options);
        this._started = true;
        return this._runner(this._source, this._operations, runOptions);
    }
}
exports.AudioEditSession = AudioEditSession;
/**
 * GGML-backed music generation via the ACE-Step engine. Owns a persistent
 * native engine: the four model stages are loaded once by `load()` and reused
 * by every `run()`.
 */
class AudioGen {
    static inferenceManagerConfig = {
        noAdditionalDownload: true
    };
    static ENGINE_ACESTEP = exports.ENGINE_ACESTEP;
    static ENGINE_MINIMAX = exports.ENGINE_MINIMAX;
    addon;
    _job;
    _runExclusive;
    _configuration;
    _logger;
    _engineType;
    _defaultInferenceSteps;
    _defaultCfgScale;
    _ditVariant;
    _lifecycleRevision;
    _destroyed;
    _pendingLoad;
    _cancelPromise;
    _cancellingResponse;
    _lastLrc;
    _cancelTerminalResolve;
    _lastUnderstand;
    _lastMetadata;
    _lastVaeBackend;
    _lastCoremlPending;
    constructor(options = {}) {
        this._logger = new QvacLogger(options.logger);
        const files = options.files ?? {};
        const config = options.config ?? {};
        this._engineType = detectEngineType(files, options.engine);
        const backendsDir = config.backendsDir;
        const threads = requireNonNegativeInt32(config.threads ?? 0, 'threads');
        this._ditVariant = files.ditVariant;
        if (this._engineType === exports.ENGINE_MINIMAX) {
            if (isMobilePlatform()) {
                throw invalidInput('MiniMax-Music3 is available on desktop only');
            }
            validateMinimaxFiles(files);
            validateMinimaxConfig(config);
            this._defaultInferenceSteps = requireInferenceSteps(config.inferenceSteps ?? 0);
            this._defaultCfgScale = requireMinimaxCfgScale(config.cfgScale ?? 0);
            this._configuration = {
                engineType: exports.ENGINE_MINIMAX,
                modelDir: files.modelDir,
                lmModelPath: files.lmModel,
                synthModelPath: files.synthModel,
                threads,
                useGPU: config.useGPU ?? false,
                device: config.device,
                coremlConditionerPath: config.coremlConditionerPath,
                coremlProfileDir: config.coremlProfileDir,
                coremlComputeUnits: config.coremlComputeUnits,
                backendsDir
            };
        }
        else {
            validateAcestepOptions(files, config);
            this._defaultInferenceSteps = requireInferenceSteps(config.inferenceSteps ?? 0);
            this._defaultCfgScale = 0;
            const ditModelPath = (0, models_1.resolveDitModelPath)({
                modelDir: files.modelDir,
                ditModel: files.ditModel,
                ditVariant: files.ditVariant
            });
            this._configuration = {
                engineType: exports.ENGINE_ACESTEP,
                modelDir: files.modelDir,
                textEncModelPath: files.textEncModel,
                lmModelPath: files.lmModel,
                ditModelPath,
                vaeModelPath: files.vaeModel,
                inferenceSteps: this._defaultInferenceSteps,
                shift: requireAcestepShift(config.shift ?? 0),
                useGPU: config.useGPU ?? false,
                backend: config.backend,
                lmBackend: config.lmBackend,
                dumpStagesDir: config.dumpStagesDir,
                nGpuLayers: requireFiniteNumber(config.nGpuLayers ?? 99, 'nGpuLayers', true),
                threads,
                backendsDir,
                ...resolveAcestepCoreml(config)
            };
        }
        this.addon = null;
        this._job = (0, infer_base_1.createJobHandler)({
            cancel: () => this.addon?.cancel() ?? Promise.resolve()
        });
        this._runExclusive = (0, infer_base_1.exclusiveRunQueue)();
        this._lifecycleRevision = 0;
        this._destroyed = false;
        this._pendingLoad = null;
        this._cancelPromise = null;
        this._cancellingResponse = null;
        this._cancelTerminalResolve = null;
        this._lastLrc = undefined;
    }
    /** Create the native engine and load its GGUF files. Idempotent. */
    async load() {
        const revision = this._lifecycleRevision;
        const loading = this._runExclusive(() => this._load(revision));
        const earlier = this._pendingLoad;
        // Already loaded: this call is a no-op, so the Core ML getters need not
        // wait behind whatever run holds the queue.
        if (this.addon && !earlier)
            return loading;
        // The getters wait for the load that creates the engine: an earlier
        // pending one when it does, otherwise this one, which may sit behind a run.
        const settled = () => loading.then(() => undefined, () => undefined);
        const pending = earlier ? earlier.then(() => (this.addon ? undefined : settled())) : settled();
        this._pendingLoad = pending;
        try {
            await loading;
        }
        finally {
            if (this._pendingLoad === pending)
                this._pendingLoad = null;
        }
    }
    async _load(revision) {
        if (revision !== this._lifecycleRevision || this._destroyed) {
            throw this._lifecycleError();
        }
        if (this.addon)
            return;
        this._logger.info(`audiogen-ggml: loading ${this._engineType} engine`);
        const addon = this._createAddon(this._configuration, this._addonOutputCallback.bind(this));
        this.addon = addon;
        // If activation fails, tear down the half-initialized native handle and
        // clear `this.addon` so a later load() can retry instead of no-op'ing on a
        // dead instance. Mirrors the cleanup pattern in tts-ggml._load().
        try {
            await addon.activate();
            if (revision !== this._lifecycleRevision || this._destroyed) {
                throw this._lifecycleError();
            }
        }
        catch (error) {
            if (this.addon === addon) {
                this.addon = null;
                try {
                    await addon.destroyInstance();
                }
                catch { }
            }
            if (error instanceof error_1.QvacErrorAudioGen)
                throw error;
            throw new error_1.QvacErrorAudioGen({
                code: error_1.ERR_CODES.FAILED_TO_LOAD,
                adds: errorMessage(error),
                cause: error instanceof Error ? error : undefined
            });
        }
        this._logger.info('audiogen-ggml: engine ready');
    }
    /**
     * Generate music from a text prompt. Returns a `QvacResponse` that streams
     * progress ticks + the PCM chunk and resolves (`await()`) with the run stats.
     */
    async run(caption, opts = {}) {
        const jobData = this._createJobData(caption, opts);
        const revision = this._lifecycleRevision;
        return new Promise((resolve, reject) => {
            const queued = this._runExclusive(() => this._admitAndWait(jobData, revision, resolve, reject));
            void queued.catch(reject);
        });
    }
    /**
     * Start a source-driven edit pipeline. Flow-Edit and Repaint operations may
     * be repeated and are executed in the exact order in which they are chained.
     * Flow-Edit is turbo DiT only (`turbo-q4`, `turbo-q8`).
     */
    /**
     * Describe an audio clip through the reverse pipeline: the engine encodes
     * the PCM, recovers the FSQ semantic codes, and the LM reports metadata and
     * a caption. `audio` is interleaved stereo float PCM at 48 kHz — the same
     * layout `sourceAudio` uses. The result streams as an `understand` output
     * item and is repeated on the terminal stats (`stats.understand`).
     */
    async understand(audio, opts = {}) {
        if (this._engineType === exports.ENGINE_MINIMAX) {
            throw invalidInput('MiniMax-Music3 does not support audio understanding');
        }
        if (!(audio instanceof Float32Array)) {
            throw invalidInput('understand audio must be a Float32Array');
        }
        if (audio.length === 0) {
            throw invalidInput('understand audio must not be empty');
        }
        if (audio.length % 2 !== 0) {
            throw invalidInput('understand audio must be interleaved stereo (even sample count)');
        }
        requireFinitePcm(audio, 'understand audio');
        const jobData = {
            type: 'understand',
            input: '',
            sourceAudio: audio,
            seed: optionalFiniteNumber(opts.seed, 'seed', true),
            vocalLanguage: opts.vocalLanguage,
            lmTemperature: optionalFiniteNumber(opts.lmTemperature, 'lmTemperature'),
            lmTopP: optionalFiniteNumber(opts.lmTopP, 'lmTopP'),
            lmTopK: optionalFiniteNumber(opts.lmTopK, 'lmTopK', true)
        };
        const revision = this._lifecycleRevision;
        return new Promise((resolve, reject) => {
            const queued = this._runExclusive(() => this._admitAndWait(jobData, revision, resolve, reject));
            void queued.catch(reject);
        });
    }
    edit(source) {
        if (this._engineType === exports.ENGINE_MINIMAX) {
            throw invalidInput('MiniMax-Music3 does not support audio editing');
        }
        return new AudioEditSession(source, async (audio, operations, options) => this._runEdit(audio, operations, options), !isSftDit(this._ditVariant, this._configuration.ditModelPath));
    }
    async _runEdit(source, operations, options) {
        const sourceAudio = requireEditSource(source);
        const jobData = {
            type: 'edit',
            input: '',
            sourceAudio,
            editOperations: [...operations],
            seed: options.seed,
            referenceAudio: options.referenceAudio,
            vocalLanguage: options.vocalLanguage,
            bpm: options.bpm,
            keyscale: options.keyscale,
            timesignature: options.timesignature,
            augmentCaptionWithMetadata: options.augmentCaptionWithMetadata,
            dcwEnabled: options.dcwEnabled,
            dcwScaler: options.dcwScaler,
            dcwHighScaler: options.dcwHighScaler,
            inferenceSteps: options.inferenceSteps,
            shift: options.shift
        };
        const revision = this._lifecycleRevision;
        return new Promise((resolve, reject) => {
            const queued = this._runExclusive(() => this._admitAndWait(jobData, revision, resolve, reject));
            void queued.catch(reject);
        });
    }
    async _admitAndWait(jobData, revision, resolve, reject) {
        if (revision !== this._lifecycleRevision) {
            throw this._lifecycleError();
        }
        const addon = this._requireAddon();
        this._lastLrc = undefined;
        this._lastUnderstand = undefined;
        this._lastMetadata = undefined;
        this._lastVaeBackend = undefined;
        this._lastCoremlPending = undefined;
        const response = this._job.start();
        let accepted;
        try {
            accepted = await addon.runJob(jobData);
        }
        catch (error) {
            const runError = new error_1.QvacErrorAudioGen({
                code: error_1.ERR_CODES.FAILED_TO_START_JOB,
                adds: errorMessage(error),
                cause: error instanceof Error ? error : undefined
            });
            response.failed(runError);
            reject(runError);
            return;
        }
        if (accepted !== true) {
            const admissionError = new error_1.QvacErrorAudioGen({ code: error_1.ERR_CODES.JOB_ALREADY_RUNNING });
            response.failed(admissionError);
            reject(admissionError);
            return;
        }
        resolve(response);
        try {
            await response.await();
        }
        catch { }
    }
    _createJobData(caption, opts) {
        if (typeof caption !== 'string' || caption.trim().length === 0) {
            throw invalidInput('caption must be a non-empty string');
        }
        this._logger.debug(`audiogen-ggml: run (caption ${caption.length} chars, lyrics=${opts.lyrics ? 'yes' : 'no'})`);
        if (this._engineType === exports.ENGINE_MINIMAX) {
            return this._createMinimaxJobData(caption, opts);
        }
        return this._createAcestepJobData(caption, opts);
    }
    _createMinimaxJobData(caption, opts) {
        assertNoAcestepGenerateOptions(opts);
        return {
            type: 'text',
            input: caption,
            lyrics: opts.lyrics ?? '[Instrumental]',
            seed: opts.seed === undefined ? undefined : requireSafeInteger(opts.seed, 'seed'),
            maxFrames: resolveMinimaxMaxFrames(opts),
            inferenceSteps: opts.inferenceSteps === undefined
                ? this._defaultInferenceSteps
                : requireInferenceSteps(opts.inferenceSteps),
            cfgScale: opts.cfgScale === undefined ? this._defaultCfgScale : requireMinimaxCfgScale(opts.cfgScale)
        };
    }
    _createAcestepJobData(caption, opts) {
        assertNoMinimaxGenerateOptions(opts);
        if (opts.lmPhase1 !== undefined && typeof opts.lmPhase1 !== 'boolean') {
            throw invalidInput('lmPhase1 must be a boolean');
        }
        const shared = requireAcestepSharedOptions(opts);
        if (opts.audioCodes !== undefined && !(opts.audioCodes instanceof Int32Array)) {
            throw invalidInput('audioCodes must be an Int32Array');
        }
        const taskType = optionalTaskType(opts.taskType);
        const referenceAudio = optionalStereoPcm(opts.referenceAudio, 'referenceAudio');
        const sourceAudio = optionalStereoPcm(opts.sourceAudio, 'sourceAudio');
        if (taskRequiresSourceAudio(taskType) &&
            (sourceAudio === undefined || sourceAudio.length === 0)) {
            throw invalidInput(`taskType '${taskType}' requires sourceAudio`);
        }
        if (opts.simpleMode !== undefined && typeof opts.simpleMode !== 'boolean') {
            throw invalidInput('simpleMode must be a boolean');
        }
        if (opts.normalizeLoudness !== undefined && typeof opts.normalizeLoudness !== 'boolean') {
            throw invalidInput('normalizeLoudness must be a boolean');
        }
        if (opts.generateLrc !== undefined && typeof opts.generateLrc !== 'boolean') {
            throw invalidInput('generateLrc must be a boolean');
        }
        if (opts.generateLrc === true) {
            if (taskType !== undefined && taskType !== 'text2music') {
                throw invalidInput("generateLrc requires taskType 'text2music'");
            }
            if (opts.lyrics === '[Instrumental]') {
                throw invalidInput('generateLrc requires lyrics to align');
            }
            if (opts.simpleMode !== true && (opts.lyrics === undefined || opts.lyrics === '')) {
                throw invalidInput('generateLrc requires lyrics to align');
            }
        }
        if (opts.computeQualityScore !== undefined && typeof opts.computeQualityScore !== 'boolean') {
            throw invalidInput('computeQualityScore must be a boolean');
        }
        if (opts.computeQualityScore === true && taskType !== undefined && taskType !== 'text2music') {
            throw invalidInput("computeQualityScore requires taskType 'text2music' (the LM code path)");
        }
        if (opts.simpleMode === true) {
            if (taskType !== undefined && taskType !== 'text2music') {
                throw invalidInput("simpleMode supports only taskType 'text2music'");
            }
            if (opts.audioCodes !== undefined) {
                throw invalidInput('simpleMode cannot take pre-supplied audioCodes');
            }
            if (opts.lyrics !== undefined && opts.lyrics !== '' && opts.lyrics !== '[Instrumental]') {
                throw invalidInput("simpleMode lyrics must be omitted (the LM writes them) or '[Instrumental]'");
            }
            if (opts.lmPhase1 === false) {
                throw invalidInput('simpleMode requires lmPhase1');
            }
        }
        if (opts.rewriteQuery !== undefined && typeof opts.rewriteQuery !== 'boolean') {
            throw invalidInput('rewriteQuery must be a boolean');
        }
        if (opts.rewriteQuery === true) {
            if (opts.simpleMode === true) {
                throw invalidInput('rewriteQuery cannot be combined with simpleMode');
            }
            if (taskType !== undefined && taskType !== 'text2music') {
                throw invalidInput("rewriteQuery supports only taskType 'text2music'");
            }
            if (opts.audioCodes !== undefined) {
                throw invalidInput('rewriteQuery cannot take pre-supplied audioCodes');
            }
            if (opts.lyrics === undefined || opts.lyrics === '' || opts.lyrics === '[Instrumental]') {
                throw invalidInput("rewriteQuery requires lyric text to preserve (use simpleMode with '[Instrumental]' for an instrumental request)");
            }
            if (opts.lmPhase1 === false) {
                throw invalidInput('rewriteQuery requires lmPhase1');
            }
        }
        if (taskType === 'lego' && (opts.track === undefined || !LEGO_TRACKS.has(opts.track))) {
            throw invalidInput(`taskType 'lego' requires track: one of ${[...LEGO_TRACKS].join('|')}`);
        }
        if (opts.track !== undefined && taskType !== 'lego') {
            throw invalidInput("track is only valid with taskType 'lego'");
        }
        const guidanceScale = optionalFiniteNumber(opts.guidanceScale, 'guidanceScale');
        if (guidanceScale !== undefined && guidanceScale < 0) {
            throw invalidInput('guidanceScale must be >= 0 (0 = engine default)');
        }
        return {
            type: 'text',
            input: caption,
            lyrics: opts.lyrics ?? (opts.simpleMode === true ? '' : '[Instrumental]'),
            simpleMode: opts.simpleMode,
            rewriteQuery: opts.rewriteQuery,
            normalizeLoudness: opts.normalizeLoudness,
            generateLrc: opts.generateLrc,
            computeQualityScore: opts.computeQualityScore,
            seed: shared.seed,
            vocalLanguage: shared.vocalLanguage,
            bpm: shared.bpm,
            keyscale: shared.keyscale,
            timesignature: shared.timesignature,
            augmentCaptionWithMetadata: shared.augmentCaptionWithMetadata,
            duration: optionalFiniteNumber(opts.duration, 'duration'),
            lmTemperature: optionalFiniteNumber(opts.lmTemperature, 'lmTemperature'),
            lmTopP: optionalFiniteNumber(opts.lmTopP, 'lmTopP'),
            lmTopK: optionalFiniteNumber(opts.lmTopK, 'lmTopK', true),
            lmCfgScale: optionalFiniteNumber(opts.lmCfgScale, 'lmCfgScale'),
            lmPhase1: opts.lmPhase1,
            dcwEnabled: shared.dcwEnabled,
            dcwScaler: shared.dcwScaler,
            dcwHighScaler: shared.dcwHighScaler,
            audioCodes: opts.audioCodes,
            referenceAudio,
            sourceAudio,
            taskType,
            track: opts.track,
            guidanceScale,
            audioCoverStrength: optionalFiniteNumber(opts.audioCoverStrength, 'audioCoverStrength'),
            coverNoiseStrength: optionalFiniteNumber(opts.coverNoiseStrength, 'coverNoiseStrength'),
            inferenceSteps: shared.inferenceSteps,
            shift: shared.shift
        };
    }
    async cancel() {
        const response = this._job.active;
        if (!response)
            return;
        if (this._cancelPromise)
            return this._cancelPromise;
        const cancellation = this._cancelActiveResponse(response);
        this._cancelPromise = cancellation;
        const cancellationError = new error_1.QvacErrorAudioGen({ code: error_1.ERR_CODES.CANCELLED });
        try {
            await cancellation;
            response.failed(cancellationError);
        }
        finally {
            if (this._cancelPromise === cancellation)
                this._cancelPromise = null;
            if (this._cancellingResponse === response)
                this._cancellingResponse = null;
            this._cancelTerminalResolve = null;
        }
    }
    async _cancelActiveResponse(response) {
        this._cancellingResponse = response;
        const terminal = new Promise((resolve) => {
            this._cancelTerminalResolve = resolve;
        });
        // A job that never reached the native engine emits no terminal event —
        // runJob can reject or be refused, and unload/destroy settles the active
        // response directly. Racing the response's own settlement keeps cancel()
        // from waiting forever on a terminal event that cannot arrive.
        const settled = response.await().then(() => undefined, () => undefined);
        try {
            await (this.addon?.cancel() ?? Promise.resolve());
            await Promise.race([terminal, settled]);
        }
        catch (error) {
            const failedError = this._failedCancelError(error);
            response.failed(failedError);
            throw failedError;
        }
    }
    /**
     * The ACE-Step VAE decoder's Core ML status: the cache directory, whether
     * this host and build can generate, and the decoder's state, route,
     * compute units, label, warm hint, timings and error. `null` for MiniMax.
     * Called during `load()`, it resolves once the load finishes. Throws when
     * nothing is loaded.
     */
    async getCoremlStatus() {
        return this._readCoremlJson((addon) => addon.coremlStatus());
    }
    /**
     * The result of the Core ML group `load()` issued: with
     * `coremlPrewarm: 'all'` and `coremlWait: 'construct'`, `success` means the VAE
     * decoder was generated (when needed), loaded and warmed before `load()`
     * returned. `null` for MiniMax. Called during `load()`, it resolves once the
     * load finishes. Throws when nothing is loaded.
     */
    async getCoremlConstruction() {
        return this._readCoremlJson((addon) => addon.coremlConstruction());
    }
    async _readCoremlJson(read) {
        if (this._engineType === exports.ENGINE_MINIMAX)
            return null;
        // load() creates the engine only when its turn in the queue comes, so a
        // getter called in the same turn as load() would find no engine yet. A
        // failed load is reported by load() itself; here it leaves nothing loaded.
        if (this._pendingLoad)
            await this._pendingLoad;
        const json = await read(this._requireAddon());
        return json.length === 0 ? null : JSON.parse(json);
    }
    async unload() {
        await this._stop(new error_1.QvacErrorAudioGen({ code: error_1.ERR_CODES.MODEL_UNLOADED }));
    }
    async destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        await this._stop(new error_1.QvacErrorAudioGen({ code: error_1.ERR_CODES.INSTANCE_DESTROYED }));
    }
    async _stop(settlementError) {
        this._lifecycleRevision++;
        const addon = this.addon;
        this.addon = null;
        let cancellation = Promise.resolve();
        let cancellationFailure = null;
        if (addon && this._job.active) {
            try {
                cancellation = addon.cancel();
            }
            catch (error) {
                cancellationFailure = this._failedCancelError(error);
            }
        }
        this._job.active?.failed(settlementError);
        await this._runExclusive(async () => {
            try {
                await cancellation;
            }
            catch (error) {
                cancellationFailure = this._failedCancelError(error);
            }
            if (!addon) {
                if (cancellationFailure)
                    throw cancellationFailure;
                return;
            }
            let destructionFailure = null;
            try {
                await addon.destroyInstance();
            }
            catch (error) {
                destructionFailure = new error_1.QvacErrorAudioGen({
                    code: error_1.ERR_CODES.FAILED_TO_DESTROY,
                    adds: errorMessage(error),
                    cause: error instanceof Error ? error : undefined
                });
            }
            if (cancellationFailure)
                throw cancellationFailure;
            if (destructionFailure)
                throw destructionFailure;
            this._logger.debug('audiogen-ggml: engine unloaded');
        });
    }
    static encode(pcm, formats, opts) {
        return (0, audio_format_1.encodePcm)(pcm, formats, opts);
    }
    static getModelKey(_params) {
        void _params;
        return 'audiogen-ggml';
    }
    _createAddon(configuration, outputCallback) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved from package prebuilds.
        const binding = require('./binding');
        return new audiogen_1.AudioGenInterface(binding, configuration, outputCallback);
    }
    _addonOutputCallback(_handle, _event, data, error) {
        if (this._cancellingResponse) {
            const cancelledData = asNativeData(data);
            const terminalError = typeof error === 'string' && error.length > 0;
            const terminalStats = cancelledData !== null &&
                (typeof cancelledData.audioDurationMs === 'number' ||
                    typeof cancelledData.totalTimeMs === 'number');
            if (terminalError || terminalStats) {
                this._cancelTerminalResolve?.();
            }
            return;
        }
        if (typeof error === 'string' && error.length > 0) {
            this._logger.error(`audiogen-ggml: engine error: ${error}`);
            this._job.fail(new error_1.QvacErrorAudioGen({
                code: error_1.ERR_CODES.INFERENCE_FAILED,
                adds: error
            }));
            return;
        }
        const d = asNativeData(data);
        if (!d)
            return;
        if (typeof d.progressTotal === 'number') {
            this._job.output({
                progress: {
                    stage: d.progressStage ?? '',
                    step: d.progressStep ?? 0,
                    total: d.progressTotal
                }
            });
            return;
        }
        if (d.outputArray) {
            this._lastLrc = typeof d.lrc === 'string' ? d.lrc : undefined;
            this._lastMetadata =
                typeof d.metadata === 'object' && d.metadata !== null ? d.metadata : undefined;
            this._lastVaeBackend =
                typeof d.vaeBackend === 'string' ? d.vaeBackend : undefined;
            this._lastCoremlPending = typeof d.coremlPending === 'boolean' ? d.coremlPending : undefined;
            this._job.output({
                outputArray: d.outputArray,
                sampleRate: d.sampleRate ?? 0,
                channels: d.channels ?? 0,
                ...(this._lastLrc !== undefined ? { lrc: this._lastLrc } : {}),
                ...(this._lastMetadata !== undefined ? { metadata: this._lastMetadata } : {})
            });
            return;
        }
        if (d.audioCodes) {
            const understood = {
                caption: d.caption ?? '',
                bpm: d.bpm ?? 0,
                duration: d.duration ?? 0,
                keyscale: d.keyscale ?? '',
                timesignature: d.timesignature ?? '',
                vocalLanguage: d.vocalLanguage ?? '',
                audioCodes: d.audioCodes,
                seed: d.seed ?? 0
            };
            this._lastUnderstand = understood;
            this._job.output({ understand: understood });
            return;
        }
        if (typeof d.audioDurationMs === 'number' || typeof d.totalTimeMs === 'number') {
            const stats = {
                ...(typeof d.audioDurationMs === 'number' ? { audioDurationMs: d.audioDurationMs } : {}),
                ...(typeof d.totalTimeMs === 'number' ? { totalTimeMs: d.totalTimeMs } : {}),
                ...(typeof d.realTimeFactor === 'number' ? { realTimeFactor: d.realTimeFactor } : {}),
                ...(typeof d.backendDevice === 'number' ? { backendDevice: d.backendDevice } : {}),
                ...(typeof d.backendId === 'number' ? { backendId: d.backendId } : {}),
                ...(typeof d.gpuFallbackReason === 'number'
                    ? { gpuFallbackReason: d.gpuFallbackReason }
                    : {}),
                ...(typeof d.emittedFrames === 'number' ? { emittedFrames: d.emittedFrames } : {}),
                ...(typeof d.arMs === 'number' ? { arMs: d.arMs } : {}),
                ...(typeof d.conditionMs === 'number' ? { conditionMs: d.conditionMs } : {}),
                ...(typeof d.flowMs === 'number' ? { flowMs: d.flowMs } : {}),
                ...(typeof d.vocoderMs === 'number' ? { vocoderMs: d.vocoderMs } : {}),
                ...(typeof d.lyricsScore === 'number' ? { lyricsScore: d.lyricsScore } : {}),
                ...(this._lastLrc !== undefined ? { lrc: this._lastLrc } : {}),
                ...(typeof d.qualityScore === 'number' ? { qualityScore: d.qualityScore } : {}),
                ...(this._lastUnderstand !== undefined ? { understand: this._lastUnderstand } : {}),
                ...(this._lastMetadata !== undefined ? { metadata: this._lastMetadata } : {}),
                ...(this._lastVaeBackend !== undefined ? { vaeBackend: this._lastVaeBackend } : {}),
                ...(this._lastCoremlPending !== undefined
                    ? { coremlPending: this._lastCoremlPending }
                    : {})
            };
            this._job.end(stats, stats);
        }
    }
    _requireAddon() {
        if (!this.addon)
            throw this._lifecycleError();
        return this.addon;
    }
    _lifecycleError() {
        return new error_1.QvacErrorAudioGen({
            code: this._destroyed ? error_1.ERR_CODES.INSTANCE_DESTROYED : error_1.ERR_CODES.NOT_LOADED
        });
    }
    _failedCancelError(error) {
        return new error_1.QvacErrorAudioGen({
            code: error_1.ERR_CODES.FAILED_TO_CANCEL,
            adds: errorMessage(error),
            cause: error instanceof Error ? error : undefined
        });
    }
}
exports.AudioGen = AudioGen;
var models_2 = require("./models");
Object.defineProperty(exports, "REGISTRY_SOURCE", { enumerable: true, get: function () { return models_2.REGISTRY_SOURCE; } });
Object.defineProperty(exports, "REGISTRY_PREFIX", { enumerable: true, get: function () { return models_2.REGISTRY_PREFIX; } });
Object.defineProperty(exports, "FIXED_MODELS", { enumerable: true, get: function () { return models_2.FIXED_MODELS; } });
Object.defineProperty(exports, "DIT_VARIANTS", { enumerable: true, get: function () { return models_2.DIT_VARIANTS; } });
Object.defineProperty(exports, "DEFAULT_DIT_VARIANT", { enumerable: true, get: function () { return models_2.DEFAULT_DIT_VARIANT; } });
Object.defineProperty(exports, "ditVariants", { enumerable: true, get: function () { return models_2.ditVariants; } });
Object.defineProperty(exports, "ditFilename", { enumerable: true, get: function () { return models_2.ditFilename; } });
Object.defineProperty(exports, "registryPath", { enumerable: true, get: function () { return models_2.registryPath; } });
Object.defineProperty(exports, "modelFilenames", { enumerable: true, get: function () { return models_2.modelFilenames; } });
Object.defineProperty(exports, "modelManifest", { enumerable: true, get: function () { return models_2.modelManifest; } });
Object.defineProperty(exports, "modelSources", { enumerable: true, get: function () { return models_2.modelSources; } });
Object.defineProperty(exports, "resolveDitModelPath", { enumerable: true, get: function () { return models_2.resolveDitModelPath; } });
Object.defineProperty(exports, "allRegistryPaths", { enumerable: true, get: function () { return models_2.allRegistryPaths; } });
var audio_format_2 = require("./lib/audio-format");
Object.defineProperty(exports, "encodePcm", { enumerable: true, get: function () { return audio_format_2.encodePcm; } });
Object.defineProperty(exports, "pcmToWav", { enumerable: true, get: function () { return audio_format_2.pcmToWav; } });
Object.defineProperty(exports, "OUTPUT_FORMATS", { enumerable: true, get: function () { return audio_format_2.SUPPORTED_FORMATS; } });
var fit_1 = require("./lib/fit");
Object.defineProperty(exports, "assessFit", { enumerable: true, get: function () { return fit_1.assessFit; } });
var error_2 = require("./error");
Object.defineProperty(exports, "ERR_CODE_RANGE", { enumerable: true, get: function () { return error_2.ERR_CODE_RANGE; } });
Object.defineProperty(exports, "ERR_CODES", { enumerable: true, get: function () { return error_2.ERR_CODES; } });
Object.defineProperty(exports, "QvacErrorAudioGen", { enumerable: true, get: function () { return error_2.QvacErrorAudioGen; } });
var audiogen_2 = require("./audiogen");
Object.defineProperty(exports, "AudioEditOperationType", { enumerable: true, get: function () { return audiogen_2.AudioEditOperationType; } });
Object.defineProperty(exports, "RepaintMode", { enumerable: true, get: function () { return audiogen_2.RepaintMode; } });
