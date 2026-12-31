/**
 * The whole print as one sentence. Every underlined word is a control; the words are what people
 * change most, and whatever else was changed joins the sentence.
 */
import { type CSSProperties, type ReactNode, useEffect } from 'react';
import { startPainting } from '../commands/paint.ts';
import { act } from '../commands/registry.ts';
import {
  choosePlateType,
  choosePrinter,
  chooseQuality,
  removeFilament,
  setFilament,
  setPurge,
  varyLayerHeight,
} from '../commands/settings.ts';
import { limitsFor } from '../engine/heights.ts';
import { printed } from '../engine/job.ts';
import { rangeOf } from '../engine/layers.ts';
import { presetFor } from '../local/fit.ts';
import { lookAtAll } from '../local/printers.ts';
import { set, useApp } from '../project/store.ts';
import type { Project } from '../project/types.ts';
import { changedSettings, choiceLabel, readable } from '../settings/edit.ts';
import { nameOf, PLATE_TEMPERATURE } from '../settings/names.ts';
import { purgePair, usualPurge } from '../settings/resolve.ts';
import { savedPresets } from '../settings/saved.ts';
import { at, list, num } from '../settings/values.ts';
import { Finder, NumberField, Options, Pop, Ramp, Stepper, Switch } from './bits.tsx';
import { Field } from './Field.tsx';
import { change, shortFilament, useSetup } from './use.ts';

/** Settings the sentence already speaks about. */
const SPOKEN =
  /^(layer_height|wall_loops|sparse_infill_(density|pattern)|enable_support|support_(type|style|on_build_plate_only|threshold_angle)|brim_(type|width))$/;

const shortPrinter = (model: string) => model.replace(/^Bambu Lab /, '');

function Word({
  children,
  changed,
  title,
  wide,
  panel,
}: {
  children: ReactNode;
  changed?: boolean;
  title: string;
  wide?: boolean;
  panel: (close: () => void) => ReactNode;
}) {
  return (
    <Pop className={`word${changed ? ' changed' : ''}`} label={children} title={title} wide={wide}>
      {panel}
    </Pop>
  );
}

function PrinterWord() {
  const { catalog, project, schema } = useSetup();
  const all = catalog.printers();
  const now = all.find((p) => p.id === project.printer.preset);
  const models = [...new Set(all.map((p) => p.model))];
  const nozzles = all.filter((p) => p.model === now?.model);
  const beds = schema.options.curr_bed_type;
  return (
    <Word
      title="Choose the printer"
      wide
      changed={Object.keys(project.printer.changes).length > 0}
      panel={() => (
        <>
          <Finder
            placeholder="Find a printer"
            value={now?.model ?? null}
            options={models.map((m) => ({ id: m, label: m, text: m }))}
            onChange={(model) => {
              const same = all.find((p) => p.model === model && p.nozzle === now?.nozzle);
              const next = same ?? all.find((p) => p.model === model && p.nozzle === '0.4');
              act(choosePrinter({ printer: (next ?? all.find((p) => p.model === model)!).id }));
            }}
          />
          <h3>Nozzle</h3>
          <Options
            row
            label="Nozzle"
            value={now?.id ?? null}
            options={nozzles.map((p) => ({
              id: p.id,
              label: /^[\d.]+$/.test(p.nozzle) ? `${p.nozzle} mm` : p.nozzle,
            }))}
            onChange={(id) => act(choosePrinter({ printer: id }))}
          />
          {catalog.hasPlates(project.printer.preset) && (
            <>
              <h3>Build plate</h3>
              <select
                aria-label="Build plate"
                value={project.bedType}
                onChange={(e) => act(choosePlateType({ plate_type: e.target.value }))}
              >
                {(beds.enumValues ?? []).map((v) => (
                  <option key={v} value={v}>
                    {choiceLabel(beds, v)}
                  </option>
                ))}
              </select>
            </>
          )}
        </>
      )}
    >
      {shortPrinter(now?.model ?? project.printer.preset)}
      {now && now.nozzle !== '0.4' ? ` with ${now.nozzle} nozzle` : ''}
    </Word>
  );
}

/** Colours that Bambu sells much of, for a quick pick. */
const COLORS = [
  '#FFFFFF',
  '#161616',
  '#8E9089',
  '#C12E1F',
  '#FF6A13',
  '#FEC600',
  '#00AE42',
  '#5E43B7',
  '#F55A74',
];

/** What the printers have loaded, for a quick pick. */
function Loaded({ slot }: { slot: number }) {
  const { catalog, project } = useSetup();
  const local = useApp((s) => s.local);
  useEffect(() => {
    lookAtAll();
  }, []);
  const { preset } = project.printer;
  const model = catalog.values('machine', preset).printer_model;
  const f = project.filaments[slot];
  return local?.printers
    .filter((p) => p.model === model)
    .map((p) => {
      const state = local.states[p.name];
      if (typeof state !== 'object' || !state.spools.length) return null;
      return (
        <div key={p.name} className="swatches" role="group" aria-label={`Loaded in ${p.name}`}>
          <small>In {p.name}</small>
          {state.spools.map((spool) => {
            const own = presetFor(catalog, preset, spool);
            // Support material has none. It shows as an empty ring.
            const color = spool.color ?? '#FFFFFF';
            const name = `${spool.name ?? spool.type}, ${spool.place}`;
            return (
              <button
                key={spool.slot}
                type="button"
                className="swatch"
                title={name}
                aria-label={name}
                aria-pressed={f.color === color && f.preset === own}
                disabled={!own}
                style={{ background: spool.color }}
                onClick={() =>
                  act(setFilament({ number: slot + 1, preset: own ?? undefined, color }))
                }
              />
            );
          })}
        </div>
      );
    });
}

function FilamentEditor({ slot }: { slot: number }) {
  const { catalog, project, schema } = useSetup();
  const f = project.filaments[slot];
  const saved = savedPresets('filament');
  const fits = catalog.filaments(project.printer.preset);
  const paint = (color: string) => act(setFilament({ number: slot + 1, color }));
  return (
    <>
      <div className="swatches" role="group" aria-label="Colour">
        <label className="swatch own" style={{ background: f.color }} title="Any colour">
          <input type="color" value={f.color} onChange={(e) => paint(e.target.value)} />
        </label>
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className="swatch"
            aria-label={c}
            aria-pressed={f.color === c}
            style={{ background: c }}
            onClick={() => paint(c)}
          />
        ))}
      </div>
      <Loaded slot={slot} />
      <Finder
        placeholder="Find a filament"
        value={f.preset}
        options={[
          ...saved.map((p) => ({ id: p.name, label: p.name, note: 'yours', text: p.name })),
          ...fits.map((p) => ({
            id: p.id,
            label: p.name,
            note: p.type,
            text: `${p.name} ${p.type}`,
          })),
        ]}
        onChange={(id) => act(setFilament({ number: slot + 1, preset: id }))}
      />
      <details>
        <summary>Temperatures and flow</summary>
        {[
          'nozzle_temperature',
          PLATE_TEMPERATURE[project.bedType],
          'filament_flow_ratio',
          'filament_max_volumetric_speed',
        ]
          .filter((k) => schema.options[k])
          .map((k) => (
            <Field key={k} k={k} where={{ kind: 'filament', slot }} />
          ))}
      </details>
    </>
  );
}

const Spool = ({ color }: { color: string }) => (
  <i className="spool" style={{ background: color }} />
);

/** What every filament change costs, and how to spend less. */
function Purging() {
  const { project, config } = useSetup();
  const { filaments, purge } = project;
  const n = filaments.length;
  const volumes = list(config.flush_volumes_matrix);
  return (
    <details>
      <summary>Purging between filaments</summary>
      <div className={`field${purge?.factor !== undefined ? ' changed' : ''}`}>
        <span className="name">How much to purge</span>
        <NumberField
          label="How much to purge"
          unit="%"
          step={5}
          value={String(Math.round((purge?.factor ?? usualPurge(config.printer_model)) * 100))}
          onCommit={(v) => act(setPurge({ factor: Number.parseFloat(v) / 100 }))}
        />
      </div>
      <div className="scroll">
        <table className="purge">
          <thead>
            <tr>
              <th>mm³</th>
              {filaments.map((f, i) => (
                <th key={i} title={`to filament ${i + 1}`}>
                  <Spool color={f.color} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filaments.map((from, i) => (
              <tr key={i}>
                <th title={`from filament ${i + 1}`}>
                  <Spool color={from.color} />
                </th>
                {filaments.map((to, k) => (
                  <td
                    key={k}
                    className={purge?.volumes?.[purgePair(from, to)] !== undefined ? 'changed' : ''}
                  >
                    {i !== k && (
                      <NumberField
                        label={`From filament ${i + 1} to ${k + 1}`}
                        step={10}
                        value={String(volumes[i * n + k])}
                        onCommit={(v) =>
                          act(setPurge({ from: i + 1, to: k + 1, mm3: Number.parseFloat(v) }))
                        }
                      />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {purge && (
        <button type="button" className="quiet" onClick={() => act(setPurge({}))}>
          Calculate from the colours again
        </button>
      )}
    </details>
  );
}

function FilamentWord() {
  const { catalog, project } = useSetup();
  const { filaments } = project;
  const name = (i: number) => shortFilament(catalog.filament(filaments[i].preset).name);
  const changed = !!project.purge || filaments.some((f) => Object.keys(f.changes).length);
  const add = (
    <button
      type="button"
      className="quiet"
      onClick={() => act(setFilament({ number: filaments.length + 1 }))}
    >
      Add another colour or material
    </button>
  );
  if (filaments.length === 1)
    return (
      <Word
        title="Choose the filament"
        wide
        changed={changed}
        panel={() => (
          <>
            <FilamentEditor slot={0} />
            {add}
          </>
        )}
      >
        <Spool color={filaments[0].color} />
        {name(0)}
      </Word>
    );
  const same = filaments.every((f) => f.preset === filaments[0].preset);
  return (
    <Word
      title="Choose the filaments"
      wide
      changed={changed}
      panel={() => (
        <>
          <ol className="slots">
            {filaments.map((f, i) => (
              <li key={i}>
                <Pop
                  wide
                  className="slot"
                  label={
                    <>
                      <b>{i + 1}</b>
                      <Spool color={f.color} />
                      <span>{name(i)}</span>
                    </>
                  }
                >
                  {() => <FilamentEditor slot={i} />}
                </Pop>
                <button
                  type="button"
                  className="icon"
                  aria-label={`Remove filament ${i + 1}`}
                  onClick={() => act(removeFilament({ number: i + 1 }))}
                >
                  ×
                </button>
              </li>
            ))}
          </ol>
          {filaments.length < 16 && add}
          <Purging />
        </>
      )}
    >
      {filaments.slice(0, 6).map((f, i) => (
        <Spool key={i} color={f.color} />
      ))}
      {same ? `${filaments.length} colours of ${name(0)}` : `${filaments.length} filaments`}
    </Word>
  );
}

/** What makes the layers uneven, if anything does. */
const unevenBy = ({ adaptive, items }: Project): 'shape' | 'file' | null =>
  adaptive !== undefined ? 'shape' : items.some((i) => i.layerHeights) ? 'file' : null;

/** Layers that follow the shape. As long as this is open, the model shows how thick they are. */
function VariableLayers() {
  const { project, config } = useSetup();
  const mode = useApp((s) => s.mode);
  const by = unevenBy(project);
  const on = !!by;
  useEffect(() => {
    set({ peek: on });
    return () => set({ peek: false });
  }, [on]);
  const { least, most } = limitsFor(config);
  const pace = project.adaptive ?? 0.5;
  const vary = (to: { on?: boolean; pace?: number }) =>
    act(varyLayerHeight({ ...to, merge: to.pace === undefined ? '' : 'pace' }));
  return (
    <>
      <Switch on={on} label="Variable layer height" onChange={(v) => vary({ on: v })} />
      {!on && (
        <p className="hint">
          Thin layers where a surface slopes, thick ones where walls are upright.
        </p>
      )}
      {by === 'file' && (
        <>
          <p className="hint">The layers are as thick as the file says.</p>
          <button type="button" className="quiet" onClick={() => vary({ on: true })}>
            Follow the shape instead
          </button>
        </>
      )}
      {by === 'shape' && (
        <label className="slider ends">
          <input
            type="range"
            aria-label="Finer or faster"
            min={0}
            max={1}
            step={0.05}
            value={pace}
            style={{ '--at': `${pace * 100}%` } as CSSProperties}
            onChange={(e) => vary({ pace: Number(e.target.value) })}
          />
          <span>Finer</span>
          <span>Faster</span>
        </label>
      )}
      {on && mode === 'prepare' && <Ramp from={`${least} mm`} to={`${most} mm`} />}
    </>
  );
}

function QualityWord() {
  const { schema, catalog, project, value } = useSetup();
  const plate = useApp((s) => s.plate);
  const own = savedPresets('process').map((p) => ({ id: p.name, label: p.name, note: 'yours' }));
  const name = (n: string) => n.replace(/^([\d.]+)mm /, '$1 mm ');
  const height = value('layer_height');
  const uneven = printed(project, plate).flatMap((i) => rangeOf(i, project, schema, catalog) ?? []);
  const presets = [
    ...own,
    ...catalog
      .processes(project.printer.preset)
      .map((p) => ({ id: p.id, label: name(p.name), note: undefined })),
  ];
  const { preset } = project.process;
  const list = (close: () => void) => (
    <div className="scroll">
      <Options
        label="Quality"
        value={preset}
        options={presets}
        onChange={(id) => {
          act(chooseQuality({ quality: id }));
          close();
        }}
      />
    </div>
  );
  return (
    <Word
      title="Choose layer height and quality"
      changed={'layer_height' in project.process.changes || !!uneven.length}
      panel={(close) => (
        <>
          {unevenBy(project) ? (
            // Out of the way, so that the model can be seen.
            <details>
              <summary>{presets.find((p) => p.id === preset)?.label ?? name(preset)}</summary>
              {list(close)}
            </details>
          ) : (
            list(close)
          )}
          <Field k="layer_height" />
          <VariableLayers />
        </>
      )}
    >
      {uneven.length
        ? `${Math.min(...uneven.map((r) => r.least)).toFixed(2)}–${Math.max(...uneven.map((r) => r.most)).toFixed(2)}`
        : Number(height)
            .toFixed(2)
            .replace(/(\.\d\d)0$/, '$1')}{' '}
      mm
    </Word>
  );
}

function WallsWord() {
  const { project, config } = useSetup();
  const n = num(config.wall_loops);
  return (
    <Word
      title="How many walls"
      changed={'wall_loops' in project.process.changes}
      panel={() => (
        <>
          <Stepper
            label="Walls"
            min={0}
            max={20}
            value={n}
            onChange={(v) => change({ wall_loops: v }, undefined, 'walls')}
          />
          <p className="hint">More walls make a part stronger than more infill does.</p>
          <details>
            <summary>Top and bottom</summary>
            <Field k="top_shell_layers" />
            <Field k="bottom_shell_layers" />
          </details>
        </>
      )}
    >
      {n === 1 ? '1 wall' : `${n || 'no'} walls`}
    </Word>
  );
}

const PATTERNS = [
  'grid',
  'gyroid',
  'crosshatch',
  'adaptivecubic',
  'cubic',
  'lightning',
  'honeycomb',
  '3dhoneycomb',
  'triangles',
  'line',
];

function InfillWord() {
  const { schema, project, config, value } = useSetup();
  const density = num(config.sparse_infill_density);
  const def = schema.options.sparse_infill_pattern;
  const pattern = value('sparse_infill_pattern');
  const known = PATTERNS.filter((p) => def.enumValues?.includes(p));
  const { changes } = project.process;
  return (
    <Word
      title="How full the inside is"
      changed={'sparse_infill_density' in changes || 'sparse_infill_pattern' in changes}
      panel={() => (
        <>
          <label className="slider">
            <output>{density} %</output>
            <input
              type="range"
              data-first
              aria-label="Infill density"
              min={0}
              max={100}
              step={5}
              value={density}
              style={{ '--at': `${density}%` } as React.CSSProperties}
              onChange={(e) =>
                change({ sparse_infill_density: `${e.target.value}%` }, undefined, 'infill')
              }
            />
          </label>
          {density > 0 && (
            <select
              aria-label="Infill pattern"
              value={pattern}
              onChange={(e) => change({ sparse_infill_pattern: e.target.value })}
            >
              {[...known, ...(def.enumValues ?? []).filter((v) => !known.includes(v))].map((v) => (
                <option key={v} value={v}>
                  {choiceLabel(def, v)}
                </option>
              ))}
            </select>
          )}
        </>
      )}
    >
      {density === 0
        ? 'no'
        : density >= 100
          ? 'solid'
          : `${density} % ${choiceLabel(def, pattern).toLowerCase()}`}
    </Word>
  );
}

function SupportWord() {
  const { project, value } = useSetup();
  const on = value('enable_support') === '1';
  const type = value('support_type');
  const tree = type.startsWith('tree');
  const manual = type.endsWith('(manual)');
  const now = !on ? 'none' : manual ? 'marked' : tree ? 'tree' : 'normal';
  const { changes } = project.process;
  const selection = useApp((s) => s.selection);
  // The brush needs to know which object is meant.
  const canPaint = (selection.length || project.items.length) === 1;
  const marked = project.items.some((i) =>
    i.parts.some((p) => p.type === 'support_enforcer' || p.paint.support?.length),
  );
  const pick = (id: string, close: () => void) => {
    if (id === 'none') change({ enable_support: false });
    else
      change({
        enable_support: true,
        support_type:
          id === 'tree' ? 'tree(auto)' : id === 'normal' ? 'normal(auto)' : 'tree(manual)',
      });
    if (id === 'marked' && canPaint && !marked) act(startPainting.support({}).then(close));
  };
  return (
    <Word
      title="Supports under overhangs"
      changed={[
        'enable_support',
        'support_type',
        'support_on_build_plate_only',
        'support_threshold_angle',
      ].some((k) => k in changes)}
      panel={(close) => (
        <>
          <Options
            label="Supports"
            value={now}
            onChange={(id) => pick(id, close)}
            options={[
              { id: 'none', label: 'None' },
              { id: 'tree', label: 'Tree', note: 'easy to remove' },
              { id: 'normal', label: 'Normal', note: 'for wide, flat overhangs' },
              { id: 'marked', label: 'Only where marked', note: 'with a brush' },
            ]}
          />
          {on && (
            <>
              <Switch
                label="Only from the plate"
                on={value('support_on_build_plate_only') === '1'}
                onChange={(v) => change({ support_on_build_plate_only: v })}
              />
              {!manual && <Field k="support_threshold_angle" />}
              {canPaint ? (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => act(startPainting.support({}).then(close))}
                >
                  {manual ? 'Paint where' : 'Paint where, or where not'}
                </button>
              ) : (
                manual && !marked && <p className="hint">Select an object to paint them on.</p>
              )}
            </>
          )}
        </>
      )}
    >
      {!on
        ? 'no supports'
        : manual
          ? 'supports where marked'
          : tree
            ? 'tree supports'
            : 'normal supports'}
    </Word>
  );
}

const BRIMS: Record<string, [word: string, label: string, note?: string]> = {
  auto_brim: ['a brim if needed', 'If needed', 'for small footprints'],
  no_brim: ['no brim', 'None'],
  outer_only: ['a brim', 'Around the outside'],
  outer_and_inner: ['a brim inside and out', 'Outside and inside'],
  brim_ears: ['brim ears', 'Only at sharp corners'],
};

function BrimWord() {
  const { schema, project, value } = useSetup();
  const type = value('brim_type');
  const known = (schema.options.brim_type.enumValues ?? []).filter((v) => BRIMS[v]);
  const { changes } = project.process;
  return (
    <Word
      title="A brim holds the print on the plate"
      changed={'brim_type' in changes || 'brim_width' in changes}
      panel={() => (
        <>
          <Options
            label="Brim"
            value={type}
            onChange={(id) => change({ brim_type: id })}
            options={known.map((v) => ({ id: v, label: BRIMS[v][1], note: BRIMS[v][2] }))}
          />
          {type !== 'no_brim' && type !== 'auto_brim' && <Field k="brim_width" />}
        </>
      )}
    >
      {BRIMS[type]?.[0] ?? choiceLabel(schema.options.brim_type, type).toLowerCase()}
    </Word>
  );
}

/** Everything else that was changed, in words while there is room for it. */
function MoreWords() {
  const { schema, project } = useSetup();
  const more = changedSettings(project).filter(
    ({ key, where }) => where.kind !== 'process' || !SPOKEN.test(key),
  );
  if (!more.length) return null;
  const words = more.slice(0, 2).map(({ key, where }) => {
    const def = schema.options[key];
    const raw =
      where.kind === 'filament'
        ? project.filaments[where.slot ?? 0].changes[key]
        : project[where.kind === 'printer' ? 'printer' : 'process'].changes[key];
    const v = readable(def, (def.type === 'points' ? list(raw).join() : at(raw)) ?? '');
    const name = nameOf(key, def).toLowerCase();
    // “bottom shell layers 10”, not “bottom shell layers 10 layers”
    const [value, unit = ''] = v.split(' ');
    const said = def.enumValues ? v.toLowerCase() : unit && name.includes(unit) ? value : v;
    const text =
      v === 'On'
        ? name
        : v === 'Off'
          ? `no ${name}`
          : `${name} ${v.length > 24 ? 'changed' : said}`;
    return (
      <Word
        key={`${key}${where.slot}`}
        changed
        title={nameOf(key, def)}
        panel={() => <Field k={key} where={where} open />}
      >
        {text}
      </Word>
    );
  });
  const rest = more.length - words.length;
  return (
    <>
      {', with '}
      {words[0]}
      {words[1] && (
        <>
          {rest ? ', ' : ' and '}
          {words[1]}
        </>
      )}
      {rest > 0 && (
        <>
          {' and '}
          <button
            type="button"
            className="word changed"
            onClick={() => set({ panel: 'settings', settingsQuery: 'is:changed' })}
          >
            {rest} more {rest === 1 ? 'change' : 'changes'}
          </button>
        </>
      )}
    </>
  );
}

export function Sentence() {
  const { config } = useSetup();
  const vase = list(config.spiral_mode)[0] === '1';
  return (
    <div className="sentence">
      Print on <PrinterWord /> in <FilamentWord /> with <QualityWord /> layers, <WallsWord />,{' '}
      <InfillWord /> infill, <SupportWord /> and <BrimWord />
      {vase ? ', as one spiral' : ''}
      <MoreWords />.
    </div>
  );
}
