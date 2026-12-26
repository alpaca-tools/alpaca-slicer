/** The live engine: slices within a moment what OrcaSlicer then works out exactly. */
export { BLOCK, Body } from './cut.ts';
export {
  adaptive,
  heightAt,
  type Limits,
  layersOf,
  type Slopes,
  shared,
  slopesOf,
} from './heights.ts';
export type { LiveJob, LiveObject, LivePart, Values } from './plan.ts';
export { type Handlers, Pool } from './pool.ts';
export { type Piece, Slicer, type Stack, stackOf } from './slice.ts';
