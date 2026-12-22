/**
 * API web usate dal pacchetto (presenti nei browser e in Node 18+), tipizzate qui così chi importa
 * il pacchetto non ha bisogno della lib DOM.
 */
export const web = globalThis as unknown as {
  TextDecoder: new (label?: string) => { decode(b: Uint8Array): string };
  TextEncoder: new () => { encode(s: string): Uint8Array };
  DecompressionStream?: new (format: 'deflate-raw') => object;
  Blob: new (parts: Uint8Array[]) => { stream(): { pipeThrough(t: object): unknown } };
  Response: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };
};
