/** Simple bodies, the settings of an A1 and a slicer to try them with. */
import { readFileSync } from 'node:fs';
import { FEATURES, type FeatureName, type Mat4, type Mesh, type PartType } from '@alpaca/formats';
import factory from 'clipper2-wasm/dist/es/clipper2z.js';
import {
  BLOCK,
  type LiveJob,
  type LiveObject,
  type Piece,
  Slicer,
  type Values,
} from '../src/index.ts';

const wasm = new URL(import.meta.resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
export const clipper = await factory({ wasmBinary: readFileSync(wasm) });

export const UNMOVED: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const moved = (x: number, y: number, z: number): Mat4 =>
  [...UNMOVED.slice(0, 12), x, y, z, 1] as Mat4;

/** A closed box; its middle is above the origin and it stands on z = 0. */
export function box(x: number, y: number, z: number): Mesh {
  const corner = (i: number) => [i & 1 ? x / 2 : -x / 2, i & 2 ? y / 2 : -y / 2, i & 4 ? z : 0];
  const sides = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return {
    positions: Float32Array.from(Array.from({ length: 8 }, (_, i) => corner(i)).flat()),
    indices: Uint32Array.from(sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d])),
  };
}

/** A closed cylinder with flat sides; the triangles of the sides come first, two for each. */
export function cylinder(radius: number, height: number, sides = 64): Mesh {
  const positions: number[] = [];
  for (const z of [0, height])
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * 2 * Math.PI;
      positions.push(radius * Math.cos(a), radius * Math.sin(a), z);
    }
  const indices: number[] = [];
  for (let i = 0; i < sides; i++) {
    const k = (i + 1) % sides;
    indices.push(i, k, sides + k, i, sides + k, sides + i);
  }
  for (let i = 1; i + 1 < sides; i++) indices.push(0, i + 1, i, sides, sides + i, sides + i + 1);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** What matters of the settings for an A1 with a 0.4 mm nozzle and 0.2 mm layers. */
export const A1: Values = {
  bottom_shell_layers: '3',
  bridge_acceleration: ['50%'],
  bridge_line_width: '100%',
  bridge_speed: ['50'],
  brim_type: 'no_brim',
  default_acceleration: ['6000'],
  detect_overhang_wall: '1',
  enable_support: '0',
  ensure_vertical_shell_thickness: 'ensure_all',
  filament_diameter: ['1.75'],
  filament_max_volumetric_speed: ['21'],
  gap_infill_speed: ['250'],
  independent_support_layer_height: '1',
  infill_anchor: '400%',
  infill_anchor_max: '20',
  infill_direction: '45',
  infill_wall_overlap: '15%',
  initial_layer_acceleration: ['500'],
  initial_layer_infill_speed: ['105'],
  initial_layer_line_width: '0.5',
  initial_layer_print_height: '0.2',
  initial_layer_speed: ['50'],
  inner_wall_line_width: '0.45',
  inner_wall_speed: ['300'],
  internal_bridge_speed: ['150%'],
  internal_solid_infill_line_width: '0.42',
  internal_solid_infill_speed: ['250'],
  layer_height: '0.2',
  line_width: '0.42',
  max_layer_height: ['0.28'],
  minimum_sparse_infill_area: '15',
  nozzle_diameter: ['0.4'],
  nozzle_temperature: ['220'],
  only_one_wall_top: '1',
  outer_wall_acceleration: ['5000'],
  outer_wall_line_width: '0.42',
  outer_wall_speed: ['200'],
  sparse_infill_density: '15%',
  sparse_infill_line_width: '0.45',
  sparse_infill_pattern: 'grid',
  sparse_infill_speed: ['270'],
  support_base_pattern_spacing: '2.5',
  support_interface_bottom_layers: '2',
  support_interface_spacing: '0.5',
  support_interface_speed: ['80'],
  support_interface_top_layers: '2',
  support_line_width: '0.42',
  support_object_xy_distance: '0.35',
  support_remove_small_overhang: '1',
  support_speed: ['150'],
  support_threshold_angle: '30',
  support_top_z_distance: '0.2',
  support_bottom_z_distance: '0.2',
  support_type: 'normal(auto)',
  thick_bridges: '1',
  thick_internal_bridges: '1',
  top_bottom_infill_wall_overlap: '25%',
  top_shell_layers: '5',
  top_shell_thickness: '1',
  top_surface_line_width: '0.42',
  top_surface_pattern: 'monotonicline',
  top_surface_speed: ['200'],
  travel_speed: ['700'],
  wall_loops: '2',
};

export interface TestPart {
  mesh: Mesh;
  type?: PartType;
  matrix?: Mat4;
  config?: Values;
}

/** Slices things, in the same slicer again and again if one is given. */
export function trial(slicer = new Slicer(clipper)) {
  const names = new Map<Mesh, string>();
  const idOf = (mesh: Mesh) => {
    let id = names.get(mesh);
    if (!id) {
      id = `mesh${names.size}`;
      names.set(mesh, id);
      slicer.setMesh(id, mesh);
    }
    return id;
  };
  const objectOf = (parts: TestPart[], at: LiveObject['at'] = [[0, 0]]): LiveObject => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const { mesh, matrix = UNMOVED, type = 'part' } of parts) {
      if (type !== 'part') continue;
      for (let i = 0; i < mesh.positions.length; i++) {
        const v = mesh.positions[i] + matrix[12 + (i % 3)];
        min[i % 3] = Math.min(min[i % 3], v);
        max[i % 3] = Math.max(max[i % 3], v);
      }
    }
    return {
      parts: parts.map(({ mesh, type = 'part', matrix = UNMOVED, config = {} }) => ({
        type,
        mesh: idOf(mesh),
        matrix,
        config,
      })),
      config: {},
      min,
      max,
      at,
    };
  };
  const all = (config: Values, ...objects: LiveObject[]): Piece[] => {
    const job: LiveJob = { config: { ...A1, ...config }, objects };
    slicer.setJob(job);
    const { z, supports } = slicer.stack;
    const pieces: Piece[] = [];
    for (const support of supports ? [false, true] : [false])
      for (let l = 0; l < z.length; l += BLOCK)
        pieces.push(slicer.slice(l, Math.min(l + BLOCK, z.length), { support }) as Piece);
    return pieces;
  };
  return { slicer, objectOf, all };
}

export const volumeOf = (pieces: Piece[]) =>
  pieces.reduce((sum, p) => sum + p.volume.reduce((a, b) => a + b, 0), 0);

/** Length in mm of each kind of line, for each layer of the plate. */
export function linesOf(pieces: Piece[]): Array<Partial<Record<FeatureName, number>>> {
  const out: Array<Partial<Record<FeatureName, number>>> = [];
  for (const { first, path } of pieces)
    for (let l = 0; l < path.layerZ.length; l++) {
      out[first + l] ??= {};
      const here = out[first + l];
      for (let i = Math.max(1, path.layerStart[l]); i < path.layerStart[l + 1]; i++) {
        if (!path.feature[i]) continue;
        const name = FEATURES[path.feature[i]];
        const p = path.positions;
        const length = Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2]);
        here[name] = (here[name] ?? 0) + length;
      }
    }
  return out;
}
