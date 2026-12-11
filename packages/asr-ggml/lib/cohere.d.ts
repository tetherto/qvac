export interface CohereOptions {
    decoder: string;
    encoder: string;
    tokenizer: string;
    audio: string;
    language?: string;
    mode?: "verbatim" | "clean";
    useGPU?: boolean;
    referenceText?: string;
}
export interface CohereWord {
    text: string;
    start: number;
    end: number;
    ctc_start: number;
    ctc_end: number;
    refined: boolean;
}
export interface CohereChunk {
    text: string;
    words: CohereWord[];
}
export declare function transcribeCohere(options: CohereOptions): Promise<CohereChunk[]>;
