declare module 'clipper2-wasm/dist/es/clipper2z.js' {
  /** `wasmBinary` or `instantiateWasm` keep it from looking for the .wasm file itself. */
  const factory: (options: {
    wasmBinary?: ArrayBufferView | ArrayBuffer;
    instantiateWasm?: (
      imports: WebAssembly.Imports,
      done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
    ) => object;
  }) => Promise<import('clipper2-wasm/dist/clipper2z').MainModule>;
  export default factory;
}
