/** The app's state. Only commands change the project; the interface and agents both go through them. */
import type { Setup, Spool, Status } from '@alpaca/local/types';
import { create } from 'zustand';
import type { Schema, SliceReport, SliceResult } from '../engine/types.ts';
import type { Need } from '../local/fit.ts';
import type { Catalog } from '../settings/catalog.ts';
import type { ConnectorShape, CutPlan } from './cut.ts';
import type { ConnectorType, Place, Plane } from './section.ts';
import type { Item, Plate, Project } from './types.ts';

export type Mode = 'prepare' | 'preview';
export type Tool = 'move' | 'rotate' | 'scale' | 'face' | 'paint' | 'cut' | 'strengthen' | null;
export type ColorBy = 'feature' | 'filament' | 'speed' | 'height' | 'width' | 'time';

export interface PlateResult {
  /** What was sliced; a result for an older state is replaced as soon as the new one is there. */
  key: string;
  exact: SliceResult | null;
  error: { message: string; report: SliceReport | null } | null;
}

/** What the live engine adds up, before it is matched with exact results. */
export interface LiveNumbers {
  seconds: number;
  layers: number;
  height: number;
  /** mm³ for each filament, without what changes of filament take. */
  volume: number[];
  changes: import('../engine/changes.ts').Changes;
  /** Supports are among what is printed. */
  supports: boolean;
}

export interface LiveResult {
  /** The state of the project that it belongs to. */
  key: string;
  preview: import('../engine/preview.ts').Preview;
  numbers: LiveNumbers | null;
  /** The state that the numbers belong to. */
  counted: string;
  /** What only the exact result shows, in words. */
  missing: string[];
}

export interface Paint {
  layer: 'support' | 'seam' | 'color' | 'fuzzy';
  brush: 'circle' | 'sphere' | 'fill' | 'bucket' | 'height';
  radius: number;
  angle: number;
  /** 0 erases; 1 enforces or is filament 1, 2 blocks or is filament 2, … */
  state: number;
}

/** What the cut would be like, while someone sets it up. */
export interface Cut {
  plane: Plane;
  /** The plane leans; otherwise it is square to one of the bed's axes. */
  tilted: boolean;
  keep: CutPlan['keep'];
  together: boolean;
  lay: boolean;
  type: ConnectorType | null;
  shape: ConnectorShape;
  /** In mm; null for what fits. */
  size: number | null;
  depth: number | null;
  gap: number;
  /** Where someone put connectors; null for places that fit. */
  places: Place[] | null;
}

/** What the server on this computer knows. */
export interface Local extends Setup {
  /** The printers that were asked how they are; a text says why one gave no answer. */
  states: Record<string, Status | string | undefined>;
}

/** Claude and other agents from outside of the browser, and whether they work in this page. */
export interface Agents {
  /** The user wants them here. */
  wanted: boolean;
  /** The browser doesn't let this page reach programs on the computer. */
  refused: boolean;
  /** Who is there, like “Claude”. */
  who: string[];
  /** They work in this page, not in another one. */
  here: boolean;
  /** What one of them does right now, like “Slice”. */
  doing: string | null;
  /** The version of the program that brings them here, when there is a newer one. */
  behind: string | null;
}

/** A print that waits for a last look and a click. */
export interface Asking {
  printer: string;
  title: string;
  /** What the settings expect to be on the bed, like “Textured PEI Plate”. */
  plate: string;
  needs: Need[];
  spools: Spool[];
  /** Which spool prints each filament; null when no loaded one can. */
  slots: Array<number | null>;
  answer(yes: { slots: number[]; levelling: boolean; timelapse: boolean } | null): void;
}

export interface State {
  ready: boolean;
  /** Why the app can't start, in words for the user. */
  failure: string | null;
  schema: Schema | null;
  catalog: Catalog | null;
  project: Project;
  past: Array<{ label: string; project: Project }>;
  future: Array<{ label: string; project: Project }>;
  plate: string;
  selection: string[];
  /** A part inside the one selected object. */
  part: string | null;
  mode: Mode;
  tool: Tool;
  paint: Paint;
  cut: Cut;
  /** What the colours of the layers show; null until someone chooses. */
  colorBy: ColorBy | null;
  /** For a moment, the colours show how thick the layers are, on the model too. */
  peek: boolean;
  /** Shown layers, 0-based and inclusive; null is "to the end". */
  layers: { from: number; to: number | null };
  /** Share of the topmost layer's moves that are shown. */
  progress: number;
  /** Kinds of lines, and `Seam` for the marks where outer walls start. */
  hidden: string[];
  results: Record<string, PlateResult>;
  live: Record<string, LiveResult | undefined>;
  /** The prime tower of each plate that prints one. */
  towers: Record<string, import('../engine/tower.ts').Tower | null>;
  job: { plate: string; percent: number; message: string } | null;
  engine: 'loading' | 'ready' | 'failed';
  autoSlice: boolean;
  panel: 'settings' | 'filaments' | null;
  settingsQuery: string;
  palette: boolean;
  notice: { id: number; text: string; undo?: boolean; error?: boolean } | null;
  /** Null on the website, which reaches neither Bambu Studio nor printers. */
  local: Local | null;
  /** A file on its way to a printer. */
  sending: { to: string; percent: number; waiting: number } | null;
  asking: Asking | null;
  agents: Agents;
}

export const emptyProject = (): Project => ({
  name: '',
  items: [],
  plates: [{ id: 'p1', name: '', events: [] }],
  printer: { preset: '', changes: {} },
  process: { preset: '', changes: {} },
  filaments: [],
  bedType: 'Textured PEI Plate',
});

export const useApp = create<State>(() => ({
  ready: false,
  failure: null,
  schema: null,
  catalog: null,
  project: emptyProject(),
  past: [],
  future: [],
  plate: 'p1',
  selection: [],
  part: null,
  mode: 'prepare',
  tool: null,
  paint: { layer: 'support', brush: 'circle', radius: 2, angle: 30, state: 1 },
  cut: {
    plane: { point: [0, 0, 0], normal: [0, 0, 1] },
    tilted: false,
    keep: 'both',
    together: false,
    lay: false,
    type: null,
    shape: 'round',
    size: null,
    depth: null,
    gap: 0.1,
    places: null,
  },
  colorBy: null,
  peek: false,
  layers: { from: 0, to: null },
  progress: 1,
  hidden: ['Travel', 'Seam'],
  results: {},
  live: {},
  towers: {},
  job: null,
  engine: 'loading',
  autoSlice: true,
  panel: null,
  settingsQuery: '',
  palette: false,
  notice: null,
  local: null,
  sending: null,
  asking: null,
  agents: { wanted: false, refused: false, who: [], here: false, doing: null, behind: null },
}));

export const app = () => useApp.getState();
export const set = useApp.setState;

const LIMIT = 100;
let merge = '';

/**
 * Replaces the project and remembers the old one. Changes with the same `merge` key in a row, like the
 * steps of one drag, count as one.
 */
export function commit(label: string, project: Project, mergeKey = '') {
  const s = app();
  if (project === s.project) return;
  const joins = mergeKey !== '' && mergeKey === merge && s.past.length > 0;
  merge = mergeKey;
  set({
    project,
    past: joins ? s.past : [...s.past.slice(1 - LIMIT), { label, project: s.project }],
    future: [],
    ...stillThere(project, s),
  });
}

/** Ends a series of merged changes. */
export const settle = () => {
  merge = '';
};

function stillThere(project: Project, s: State) {
  const ids = new Set(project.items.map((i) => i.id));
  const selection = s.selection.filter((id) => ids.has(id));
  const plate = project.plates.some((p) => p.id === s.plate) ? s.plate : project.plates[0].id;
  const parts = project.items.find((i) => i.id === selection[0])?.parts ?? [];
  return {
    selection: selection.length === s.selection.length ? s.selection : selection,
    plate,
    part: parts.some((p) => p.id === s.part) ? s.part : null,
  };
}

export function step(back: boolean): string | null {
  const s = app();
  const from = back ? s.past : s.future;
  const entry = from[from.length - 1];
  if (!entry) return null;
  merge = '';
  const other = { label: entry.label, project: s.project };
  set({
    project: entry.project,
    past: back ? s.past.slice(0, -1) : [...s.past, other],
    future: back ? [...s.future, other] : s.future.slice(0, -1),
    ...stillThere(entry.project, s),
  });
  return entry.label;
}

export const itemsOn = (project: Project, plate: string): Item[] =>
  project.items.filter((i) => i.plate === plate);

export function plateOf(project: Project, id: string): Plate {
  const p = project.plates.find((x) => x.id === id);
  if (!p) throw new Error('There is no such plate.');
  return p;
}

export function changeItems(project: Project, ids: string[], fn: (item: Item) => Item): Project {
  const wanted = new Set(ids);
  return { ...project, items: project.items.map((i) => (wanted.has(i.id) ? fn(i) : i)) };
}

let notices = 0;
export function notify(text: string, opts: { undo?: boolean; error?: boolean } = {}) {
  set({ notice: { id: ++notices, text, ...opts } });
}
