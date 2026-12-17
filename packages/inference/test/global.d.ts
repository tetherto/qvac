/// <reference types="bare" />

declare module 'hyperdht/testnet' {
  interface Testnet {
    bootstrap: { host: string; port: number }[]
    destroy(): Promise<void>
  }
  export default function createTestnet(size?: number): Promise<Testnet>
}
