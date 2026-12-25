/** Files that leave the app: the project, sliced plates and plain models. */
import {
  COMPATIBLE_VERSION,
  joinMeshes,
  multiply,
  type PlateImages,
  type WriteInput,
  writeStl,
  writeThreeMf,
} from '@alpaca/formats';
import type { Tower } from '../engine/tower.ts';
import type { Config, Schema, SliceResult } from '../engine/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { configOf } from '../settings/edit.ts';
import { at } from '../settings/values.ts';
import { bedOf } from './import.ts';
import { getMesh, itemMatrix } from './meshes.ts';
import type { Project } from './types.ts';

/** Bambu Studio's names for values that Orca has renamed; Orca reads these as well. */
const BAMBU: Record<string, Record<string, string>> = {
  enable_arc_fitting: { enabled: '1', disabled: '0' },
  ensure_vertical_shell_thickness: {
    ensure_all: 'enabled',
    ensure_moderate: 'partial',
    ensure_critical_only: 'partial',
    none: 'disabled',
  },
};

/** Orca's configuration with the notes that Bambu Studio and Orca keep about it. */
export function projectSettings(
  project: Project,
  schema: Schema,
  catalog: Catalog,
): Record<string, string | string[]> {
  const out: Config = { ...configOf(schema, catalog, project) };
  for (const [key, names] of Object.entries(BAMBU)) {
    const v = at(out[key]);
    if (v !== undefined && names[v]) out[key] = names[v];
  }
  const { printer, process, filaments } = project;
  // Both apps reset every value that isn't listed here when they open a project.
  const keys = (c: Config, base?: Config) =>
    [...new Set([...Object.keys(c), ...Object.keys(base ?? {})])].sort().join(';');
  return {
    ...out,
    from: 'project',
    name: 'project_settings',
    version: COMPATIBLE_VERSION,
    printer_model: String(catalog.values('machine', printer.preset).printer_model ?? ''),
    printer_variant: String(catalog.values('machine', printer.preset).printer_variant ?? ''),
    print_compatible_printers: [printer.preset],
    inherits_group: ['', ...filaments.map(() => ''), ''],
    different_settings_to_system: [
      keys(process.changes, process.base),
      ...filaments.map((f) => keys(f.changes, f.base)),
      keys(printer.changes, printer.base),
    ],
  };
}

export interface ExportOptions {
  /** Sliced plates by plate id; the file is a `.gcode.3mf` then. */
  sliced?: Map<string, SliceResult>;
  images?: Map<string, PlateImages>;
  /** Where the prime towers ended up. */
  towers?: Record<string, Tower | null>;
}

/** Bambu Studio's place for a tower that nobody has moved. */
const TOWER = [15, 220];

export function projectFile(
  project: Project,
  schema: Schema,
  catalog: Catalog,
  { sliced, images, towers = {} }: ExportOptions = {},
): Uint8Array {
  const machine = catalog.values('machine', project.printer.preset);
  const plates = sliced ? project.plates.filter((p) => sliced.has(p.id)) : project.plates;
  const index = new Map(plates.map((p, i) => [p.id, i]));
  const corners = plates.map((p) => towers[p.id]?.position ?? p.tower ?? TOWER);
  const input: WriteInput = {
    title: project.name,
    bed: bedOf(machine),
    printerModelId: catalog.modelId(project.printer.preset),
    settings: {
      ...projectSettings(project, schema, catalog),
      wipe_tower_x: corners.map((c) => String(c[0])),
      wipe_tower_y: corners.map((c) => String(c[1])),
    },
    plates: plates.map((p) => {
      const result = sliced?.get(p.id);
      return {
        name: p.name,
        settings: { bed_type: project.bedType, filament_map_mode: 'Auto For Flush' },
        events: p.events,
        images: images?.get(p.id),
        ...(result
          ? {
              sliced: {
                gcode: result.gcode,
                toolpath: result.toolpath,
                stats: result.report.stats!,
              },
            }
          : {}),
      };
    }),
    objects: project.items
      .filter((i) => index.has(i.plate))
      .map((i) => ({
        name: i.name,
        parts: i.parts.map((p) => ({ ...p, mesh: getMesh(p.mesh) })),
        settings: i.settings,
        transform: itemMatrix(i),
        plate: index.get(i.plate)!,
        printable: i.printable,
        layerHeights: i.layerHeights,
      })),
  };
  return writeThreeMf(input);
}

/** The solid parts as they stand on the bed. */
export function modelFile(project: Project, plate: string): Uint8Array {
  const meshes = project.items
    .filter((i) => i.plate === plate)
    .flatMap((i) =>
      i.parts
        .filter((p) => p.type === 'part')
        .map((p) => ({ mesh: getMesh(p.mesh), matrix: multiply(itemMatrix(i), p.matrix) })),
    );
  if (!meshes.length) throw new Error('There is no model on this plate.');
  return writeStl(joinMeshes(meshes));
}
