/** What a slice says about itself, in the engine's own words. */
export interface SliceStats {
  printTimeSec: number;
  /** One entry per filament. */
  filamentMm: number[];
  filamentCm3: number[];
  filamentG: number[];
  filamentCost: number[];
  layers: number;
  maxZ: number;
  sliceInfo?: SliceInfo;
}

/** What time and filament go into. Every second is counted once. */
export interface Usage {
  seconds: {
    /** By kind of line, named as in the G-code. */
    roles: Record<string, number>;
    travel: number;
    retract: number;
    /** Changing the filament or the nozzle, with purging and everything around it. */
    change: number;
    other: number;
    /** The first one has everything that happens before it. */
    layers: number[];
  };
  /** mm³ for each filament. What is missing to all that was used is in the prime tower. */
  volumes: { model: number[]; support: number[]; flushed: number[] };
  /** Changes of the filament in a nozzle. */
  changes: number;
}

export interface SliceInfo {
  firstLayerTime: number;
  toolpathOutside: boolean;
  labelObjectEnabled: boolean;
  supportUsed: boolean;
  warnings: Array<{ level: number; msg: string; errorCode: string; params: string[] }>;
  limitFilamentMaps?: number[];
  layerFilaments: Array<{ filaments: number[]; ranges: Array<[number, number]> }>;
  filamentChangeSequence: number[];
  nozzleChangeSequence?: number[];
  optimalAssignment?: number[];
  firstLayerBBox?: {
    firstExtruder: number;
    bedType: string;
    firstLayerTime: number;
    nozzleDiameter: number;
    bboxAll: number[];
    objects: Array<{
      id: number | null;
      wipeTower?: boolean;
      bbox: number[];
      area: number;
      layerHeight: number;
      name: string;
    }>;
  };
}

/** Something that happens at a height: a colour change, a pause or custom G-code. */
export interface PlateGcode {
  z: number;
  type: 'color_change' | 'pause' | 'custom' | 'tool_change' | 'template';
  extruder?: number;
  color?: string;
  extra?: string;
}

export const PLATE_GCODE_TYPES = [
  'color_change',
  'pause',
  'tool_change',
  'template',
  'custom',
] as const;
