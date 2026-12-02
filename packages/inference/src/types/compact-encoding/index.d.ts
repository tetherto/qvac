declare module 'compact-encoding' {
  export interface State {
    start: number
    end: number
    buffer: Uint8Array | null
  }

  export interface Encoding<T> {
    preencode(state: State, value: T): void
    encode(state: State, value: T): void
    decode(state: State): T
  }

  const c: {
    state(): State
    encode<T>(encoding: Encoding<T>, value: T): Uint8Array
    decode<T>(encoding: Encoding<T>, buffer: Uint8Array): T
    uint: Encoding<number>
    string: Encoding<string>
    fixed32: Encoding<Uint8Array>
    array<T>(encoding: Encoding<T>): Encoding<T[]>
  }

  export default c
}
