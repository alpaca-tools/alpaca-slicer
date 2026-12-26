/** The project: plain data that is never changed in place, so undo is a list of earlier projects. */
import type { Mat4, Paint, PartType } from '@alpaca/formats';
import type { PlateGcode } from '../engine/types.ts';
import type { Setup } from '../settings/resolve.ts';

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface Part {
  id: string;
  name: string;
  type: PartType;
  /** Key in the mesh store. */
  mesh: string;
  /** Part to object. */
  matrix: Mat4;
  settings: Record<string, string>;
  paint: Paint;
}

export interface Item {
  id: string;
  name: string;
  plate: string;
  parts: Part[];
  /** Of the object's centre, in bed coordinates. */
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
  settings: Record<string, string>;
  printable: boolean;
  /** Layer heights that a file brought along, as [z, height, …] from the bottom to the top. */
  layerHeights?: number[];
}

export interface Plate {
  id: string;
  name: string;
  /** Colour changes and pauses at a height. */
  events: PlateGcode[];
  /** The corner of the prime tower; the engine's default when missing. */
  tower?: [number, number];
}

export interface Project extends Setup {
  name: string;
  items: Item[];
  plates: Plate[];
  /** Filaments may print together although their nozzle temperatures don't overlap. */
  mixedTemperatures?: boolean;
  /** Layers follow the shape of the objects, from 0, the finest, to 1, the fastest. Even ones when missing. */
  adaptive?: number;
}
