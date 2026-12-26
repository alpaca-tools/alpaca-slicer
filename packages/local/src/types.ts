/** What the page and this server tell each other. */

/** Neither addresses nor serial numbers nor access codes: those stay with the server. */
export interface PrinterInfo {
  name: string;
  /** As its presets call it, like “Bambu Lab A1 mini”; empty when the list doesn't say. */
  model: string;
  nozzle_mm?: number;
  plate?: string;
  /** Prints may start from the app, because its owner has set it up for that. */
  takes_jobs: boolean;
}

export interface Setup {
  /** Bambu Studio is on this computer. */
  studio: boolean;
  printers: PrinterInfo[];
}

export interface Spool {
  /** How the printer counts: 0 to 15 in an AMS, 254 for the spool beside it. */
  slot: number;
  place: string;
  type: string;
  name?: string;
  /** Bambu Lab's number of the filament, like “GFA00”. */
  id?: string;
  color?: string;
  percent_left?: number;
}

export interface Status {
  state: 'ready' | 'printing' | 'paused' | 'unknown';
  job?: string;
  percent?: number;
  minutes_left?: number;
  nozzle_mm?: number;
  spools: Spool[];
  /** It takes jobs only from Bambu Lab's own programs. Not every printer says so. */
  locked?: boolean;
}

export interface Start {
  /** In the top folder of the SD card. */
  file: string;
  /** Where each filament of the file comes from, as spools are counted; -1 for one it doesn't use. */
  slots: number[];
  levelling: boolean;
  timelapse: boolean;
}
