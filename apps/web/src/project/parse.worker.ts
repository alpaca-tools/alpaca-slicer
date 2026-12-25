import { readModel } from './read.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (e: MessageEvent<{ id: number; name: string; bytes: Uint8Array }>) => {
  const { id, name, bytes } = e.data;
  try {
    const file = readModel(name, bytes);
    const buffers = new Set<ArrayBuffer>();
    for (const o of file.objects)
      for (const p of o.parts) {
        buffers.add(p.mesh.positions.buffer as ArrayBuffer);
        buffers.add(p.mesh.indices.buffer as ArrayBuffer);
      }
    scope.postMessage({ id, file }, [...buffers]);
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
