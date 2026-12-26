/** Turns a printer's report into the few things the page shows. */
import type { Spool, Status } from './types.ts';

interface Tray {
  id?: string | number;
  tray_type?: string;
  tray_sub_brands?: string;
  tray_color?: string;
  tray_info_idx?: string;
  tag_uid?: string;
  remain?: string | number;
}

/** What a printer sends, in its own words. Only what is used here. */
export type Report = Record<string, unknown> & {
  gcode_state?: string;
  subtask_name?: string;
  mc_percent?: string | number;
  mc_remaining_time?: string | number;
  nozzle_diameter?: string | number;
  ams?: { ams?: Array<{ id: string | number; tray?: Tray[] }>; tray_now?: string | number };
  vt_tray?: Tray;
  fun?: string;
};

const STATES: Record<string, Status['state']> = {
  IDLE: 'ready',
  FINISH: 'ready',
  FAILED: 'ready',
  PREPARE: 'printing',
  SLICING: 'printing',
  RUNNING: 'printing',
  PAUSE: 'paused',
};

/** Set while a printer wants its commands signed, which it does outside of Developer Mode. */
const SIGNED = 0x20000000;

function spool(tray: Tray, slot: number, place: string): Spool | null {
  if (!tray.tray_type) return null;
  const color = /^[0-9a-f]{8}$/i.test(tray.tray_color ?? '') ? tray.tray_color! : '';
  // Only spools with Bambu Lab's tag are measured.
  const tagged = /[1-9a-f]/i.test(String(tray.tag_uid ?? ''));
  return {
    slot,
    place,
    type: tray.tray_type,
    ...(tray.tray_sub_brands ? { name: tray.tray_sub_brands } : {}),
    ...(tray.tray_info_idx ? { id: tray.tray_info_idx } : {}),
    // The last two digits say how opaque it is; 00 is clear filament.
    ...(color && !color.endsWith('00') ? { color: `#${color.slice(0, 6).toUpperCase()}` } : {}),
    ...(tagged && Number(tray.remain) >= 0 ? { percent_left: Number(tray.remain) } : {}),
  };
}

export function statusOf(r: Report): Status {
  const state = STATES[r.gcode_state ?? ''] ?? 'unknown';
  const busy = state === 'printing' || state === 'paused';
  const units = r.ams?.ams ?? [];
  const spools = units.flatMap((unit) =>
    (unit.tray ?? []).map((tray) => {
      const place = `${units.length > 1 ? `AMS ${Number(unit.id) + 1}, ` : ''}slot ${Number(tray.id) + 1}`;
      return spool(tray, Number(unit.id) * 4 + Number(tray.id), place);
    }),
  );
  // Next to an AMS, printers go on reporting a spool that may not be there.
  if (r.vt_tray && (!units.length || String(r.ams?.tray_now) === '254'))
    spools.push(spool(r.vt_tray, 254, 'the spool holder'));
  const flags = /^[0-9a-f]+$/i.test(r.fun ?? '') ? BigInt(`0x${r.fun}`) : null;
  return {
    state,
    ...(busy && r.subtask_name ? { job: r.subtask_name } : {}),
    ...(busy ? { percent: Number(r.mc_percent ?? 0) } : {}),
    ...(busy && r.mc_remaining_time !== undefined
      ? { minutes_left: Number(r.mc_remaining_time) }
      : {}),
    ...(Number(r.nozzle_diameter) > 0 ? { nozzle_mm: Number(r.nozzle_diameter) } : {}),
    spools: spools.filter((s) => s !== null),
    ...(flags === null ? {} : { locked: !!(flags & BigInt(SIGNED)) }),
  };
}
