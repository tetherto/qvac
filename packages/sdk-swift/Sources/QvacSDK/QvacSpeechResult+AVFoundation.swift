#if canImport(AVFoundation)
import AVFoundation

extension QvacSpeechResult {
    /// The samples as a mono float buffer at `sampleRate`, ready for `AVAudioPlayerNode`. Nil when the worker sent
    /// no audio frame with a sample rate.
    public func pcmBuffer() -> AVAudioPCMBuffer? {
        guard let sampleRate,
            let format = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 1),
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)),
            let channel = buffer.floatChannelData?[0]
        else { return nil }
        for (index, sample) in samples.enumerated() {
            channel[index] = Float(sample / 32768)
        }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        return buffer
    }
}
#endif
