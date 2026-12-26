/** What the page and the workers of the live engine tell each other. */
import type { Mesh } from '@alpaca/formats';
import type { LiveJob } from './plan.ts';
import type { Piece } from './slice.ts';

export type ToWorker =
  /** `now` holds the number of the current job, where memory can be shared. */
  | { type: 'start'; module: WebAssembly.Module; now: Int32Array | null }
  | { type: 'mesh'; id: string; mesh: Mesh }
  /** `keep` names the meshes that may still be needed. */
  | { type: 'job'; number: number; job: LiveJob; keep: string[] }
  /**
   * Asks for the layers from `from` up to `to`, or for their supports. `have` is the mark of what this
   * worker sent for them.
   */
  | {
      type: 'layers';
      number: number;
      from: number;
      to: number;
      support: boolean;
      have?: string;
    };

export type FromWorker =
  /** Answers come in the order of the questions. Null: gave up, because a newer job came in. */
  | { type: 'piece'; number: number; piece: Piece | 'same' | null }
  | { type: 'failed'; number: number; message: string };
