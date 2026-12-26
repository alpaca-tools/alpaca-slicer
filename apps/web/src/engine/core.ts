/**
 * Calls into an engine instance: packs jobs, copies them into its memory and reads the answers. Runs the
 * same in the browser's worker and in Node.
 *
 * Adapted from CubbySlicer (src/engine/worker), AGPL-3.0, see NOTICE.md. The engine's memory can grow
 * during any call and replace its views, so none is kept; every pointer it returns is checked.
 */
import { determinant, type Mesh } from '@alpaca/formats';
import type { Config, JobObject, JobPart, SliceJob, SliceReport } from './types.ts';

export interface EngineModule {
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAPU32: Uint32Array;
  _malloc(n: number): number;
  _free(p: number): void;
  _cs_version(): number;
  _cs_describe_config(...a: number[]): number;
  _cs_slice(...a: number[]): number;
  _cs_orient(...a: number[]): number;
  _cs_tool(...a: number[]): number;
  _cs_free(p: number): void;
  UTF8ToString(p: number): string;
  /** Only in the multithreaded build. */
  _cs_slice_start?(...a: number[]): number;
  _cs_thread_count?(): number;
  csTerminateThreads?(): void;
  csSyncHeap?(): void;
}

export const BRIDGE_ABI = 1;

const enc = new TextEncoder();
const dec = new TextDecoder();
const json = (v: unknown) => enc.encode(JSON.stringify(v));

export function checkVersion(mod: EngineModule): { version: string; bridge: number } {
  const info = JSON.parse(mod.UTF8ToString(mod._cs_version()));
  if (info.bridge !== BRIDGE_ABI)
    throw new Error(`This engine speaks interface ${info.bridge}, the app needs ${BRIDGE_ABI}.`);
  return info;
}

function u32(mod: EngineModule, ptr: number): number {
  mod.csSyncHeap?.();
  const p = ptr >>> 0;
  if (p % 4 || p + 4 > mod.HEAPU8.byteLength) throw new Error('The engine returned a bad pointer.');
  return mod.HEAPU32[p >>> 2] >>> 0;
}

function copyOut(mod: EngineModule, ptr: number, len: number): Uint8Array {
  mod.csSyncHeap?.();
  const p = ptr >>> 0;
  if (!p || p + len > mod.HEAPU8.byteLength) throw new Error('The engine returned a bad buffer.');
  // slice() on shared memory would stay shared, and shared memory can't be transferred or decoded.
  const out = new Uint8Array(len);
  out.set(mod.HEAPU8.subarray(p, p + len));
  return out;
}

/** Everything allocated for one call, freed together. */
class Scratch {
  private own: number[] = [];
  private theirs: number[] = [];
  private mod: EngineModule;
  constructor(mod: EngineModule) {
    this.mod = mod;
  }
  private alloc(n: number): number {
    const p = this.mod._malloc(Math.max(4, n)) >>> 0;
    if (!p) throw new Error('The engine is out of memory.');
    this.own.push(p);
    this.mod.csSyncHeap?.();
    return p;
  }
  put(bytes: Uint8Array): number {
    const p = this.alloc(bytes.byteLength);
    this.mod.HEAPU8.set(bytes, p);
    return p;
  }
  words(n: number): number {
    const p = this.alloc(n * 4);
    this.mod.HEAPU32.fill(0, p >>> 2, (p >>> 2) + n);
    return p;
  }
  /** Reads a (pointer, length) pair the engine filled and takes ownership of the buffer. */
  take(at: number): Uint8Array | null {
    const p = u32(this.mod, at);
    const len = u32(this.mod, at + 4);
    if (p) this.theirs.push(p);
    return p && len ? copyOut(this.mod, p, len) : null;
  }
  free() {
    // After a crash the instance may refuse; its worker is replaced then.
    try {
      for (const p of this.theirs) this.mod._cs_free(p);
      for (const p of this.own) this.mod._free(p);
    } catch {}
  }
}

/** Collects meshes in one buffer; the job refers to them by offset, and a shared mesh is stored once. */
class Blob {
  private size = 0;
  private offsets = new Map<ArrayBufferView, number>();
  private place(a: Float32Array | Uint32Array): number {
    let at = this.offsets.get(a);
    if (at === undefined) {
      at = this.size;
      this.size += a.byteLength;
      this.offsets.set(a, at);
    }
    return at;
  }
  add(m: Mesh) {
    return {
      vertexOffset: this.place(m.positions),
      vertexCount: m.positions.length / 3,
      indexOffset: this.place(m.indices),
      triangleCount: m.indices.length / 3,
    };
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    for (const [a, at] of this.offsets)
      out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    return out;
  }
}

const flipped = new WeakMap<Uint32Array, Uint32Array>();
/**
 * The engine takes the winding as it is, so a mirrored part has to be turned inside out first. A painted
 * one it mirrors itself: how paint divides a triangle depends on the order of its corners.
 */
function windingFor({ mesh, transform, paint }: JobPart): Mesh {
  const painted = Object.values(paint ?? {}).some((list) => list.length);
  if (determinant(transform) >= 0 || painted) return mesh;
  let indices = flipped.get(mesh.indices);
  if (!indices) {
    indices = mesh.indices.slice();
    for (let i = 0; i < indices.length; i += 3) {
      const t = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = t;
    }
    flipped.set(mesh.indices, indices);
  }
  return { positions: mesh.positions, indices };
}

function packObjects(objects: JobObject[], blob: Blob, defaults: Config) {
  const part = (p: JobPart, config: Config) => ({
    name: p.name,
    ...blob.add(windingFor(p)),
    transform: p.transform,
    config,
    ...(p.paint && Object.keys(p.paint).length ? { paint: p.paint } : {}),
  });
  return objects.map((o) => {
    const [first, ...rest] = o.parts;
    // The engine has no settings for the first part alone: they become the object's. Other solid parts
    // must not pick them up, so they get the object's own value back.
    const shield = (p: JobPart): Config => {
      if (p.type !== 'part') return p.config;
      const config = { ...p.config };
      for (const key of Object.keys(first.config))
        config[key] ??= o.config[key] ?? defaults[key] ?? (key === 'extruder' ? '1' : '');
      return config;
    };
    return {
      ...part(first, { ...o.config, ...first.config }),
      name: o.name,
      ...(rest.length ? { parts: rest.map((p) => ({ ...part(p, shield(p)), type: p.type })) } : {}),
      ...(o.layerHeightProfile?.length ? { layerHeightProfile: o.layerHeightProfile } : {}),
    };
  });
}

export function packJob(job: SliceJob): { json: Uint8Array; blob: Uint8Array } {
  const blob = new Blob();
  const objects = packObjects(job.objects, blob, job.config);
  const options = {
    validate: true,
    dropToBed: false,
    mixedTemperatures: job.mixedTemperatures ?? false,
    ...(job.customGcodes?.length ? { customGcodes: job.customGcodes } : {}),
  };
  return { json: json({ config: job.config, options, objects }), blob: blob.bytes() };
}

export class EngineStall extends Error {}

/** Waits for the engine thread without blocking this one, which starts its helpers and relays progress. */
export type Wait = (mod: EngineModule, state: number) => Promise<number>;

export async function slice(
  mod: EngineModule,
  job: SliceJob,
  wait?: Wait,
): Promise<{ gcode: Uint8Array | null; report: SliceReport }> {
  const packed = packJob(job);
  const s = new Scratch(mod);
  try {
    const args = [
      s.put(packed.json),
      packed.json.byteLength,
      s.put(packed.blob),
      packed.blob.byteLength,
    ];
    const out = s.words(4);
    args.push(out, out + 4, out + 8, out + 12);
    let code: number;
    let threads = 1;
    const state = wait && mod._cs_slice_start ? s.words(2) : 0;
    if (state && mod._cs_slice_start!(...args, state) === 0) {
      code = await wait!(mod, state);
      threads = mod._cs_thread_count?.() ?? 1;
    } else code = mod._cs_slice(...args);
    const gcode = s.take(out);
    const text = s.take(out + 8);
    const report: SliceReport = text
      ? JSON.parse(dec.decode(text))
      : { ok: false, error: `The engine stopped with code ${code}.`, warnings: [], stats: null };
    report.threads = threads;
    report.warnings ??= [];
    if (code !== 0) report.ok = false;
    return { gcode, report };
  } finally {
    s.free();
  }
}

function callJson(
  mod: EngineModule,
  inputs: Uint8Array[],
  fn: (...a: number[]) => number,
  blobOut = false,
) {
  const s = new Scratch(mod);
  try {
    const args = inputs.flatMap((b) => [s.put(b), b.byteLength]);
    const out = s.words(4);
    args.push(out, out + 4);
    if (blobOut) args.push(out + 8, out + 12);
    const code = fn(...args);
    const text = s.take(out);
    const blob = blobOut ? s.take(out + 8) : null;
    if (!text) throw new Error(`The engine gave no answer (code ${code}).`);
    return { reply: JSON.parse(dec.decode(text)), blob };
  } finally {
    s.free();
  }
}

export function describe(mod: EngineModule) {
  return callJson(mod, [], (...a) => mod._cs_describe_config(...a)).reply;
}

function checked(reply: any, what: string) {
  if (!reply?.ok) throw new Error(reply?.error || `${what} failed.`);
  return reply;
}

/** The rotation (row-major 3x3, applied before the object's own) that Orca's auto-orient suggests. */
export function orient(mod: EngineModule, object: JobObject): number[] {
  const { json: j, blob } = packJob({ config: {}, objects: [object] });
  return checked(callJson(mod, [j, blob], (...a) => mod._cs_orient(...a)).reply, 'Auto-orient')
    .rotation;
}

function runTool(mod: EngineModule, request: unknown, blob: Uint8Array, what: string) {
  const out = callJson(mod, [json(request), blob], (...a) => mod._cs_tool(...a), true);
  const reply = checked(out.reply, what);
  const bytes = out.blob ?? new Uint8Array(0);
  const meshes: Mesh[] = (reply.meshes ?? []).map((r: any) => {
    const v = r.vertexCount * 12;
    const t = r.triangleCount * 12;
    if (!(r.vertexOffset + v <= bytes.byteLength && r.indexOffset + t <= bytes.byteLength))
      throw new Error('The engine returned a bad mesh.');
    return {
      positions: new Float32Array(bytes.slice(r.vertexOffset, r.vertexOffset + v).buffer),
      indices: new Uint32Array(bytes.slice(r.indexOffset, r.indexOffset + t).buffer),
    };
  });
  return { result: reply.result, meshes };
}

export function tool(mod: EngineModule, op: string, args: unknown, meshes: Mesh[]) {
  const blob = new Blob();
  const refs = meshes.map((m) => blob.add(m));
  return runTool(mod, { op, args, meshes: refs }, blob.bytes(), op);
}

export function arrange(mod: EngineModule, config: Config, objects: JobObject[], args: unknown) {
  const blob = new Blob();
  const packed = packObjects(objects, blob, config);
  const request = { op: 'arrange', args, config, options: {}, objects: packed };
  return runTool(mod, request, blob.bytes(), 'Arranging').result;
}
