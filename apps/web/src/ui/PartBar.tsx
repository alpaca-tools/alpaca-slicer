/** Takes the place of the toolbar while a part is selected: what it is, how large, and its own settings. */
import type { PartType } from '@alpaca/formats';
import { useMemo } from 'react';
import { changePart, copyPart, deletePart, isPrinted, picked } from '../commands/parts.ts';
import { act } from '../commands/registry.ts';
import { assignFilament } from '../commands/settings.ts';
import { slotOf } from '../project/filaments.ts';
import { frameOf } from '../project/frame.ts';
import { getMesh } from '../project/meshes.ts';
import { SHAPES, type Shape, shapeOf } from '../project/shapes.ts';
import { fillOf, isSpot } from '../project/spots.ts';
import { set, useApp } from '../project/store.ts';
import type { Item, Part, Vec3 } from '../project/types.ts';
import { HELPERS } from '../viewer/model.ts';
import { NumberField, Options, Pop } from './bits.tsx';
import { OwnSettings, ownCount } from './OwnSettings.tsx';
import { change, useSetup } from './use.ts';

const KINDS: Array<{ id: PartType; label: string; note: string }> = [
  { id: 'modifier', label: 'Other settings', note: 'in this area' },
  { id: 'negative', label: 'Hole', note: 'cut out of the object' },
  { id: 'support_enforcer', label: 'Supports', note: 'for overhangs here' },
  { id: 'support_blocker', label: 'No supports', note: 'in this area' },
  { id: 'part', label: 'Printed', note: 'as a part of the object' },
];

const SHAPE_NAMES: Record<Shape, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Ball',
  cone: 'Cone',
};

/** The colour that stands for a part: that of its filament, or of what it does. */
export function PartDot({ item, part }: { item: Item; part: Part }) {
  const filaments = useApp((s) => s.project.filaments);
  const color = part.type === 'part' ? filaments[slotOf(item, part)]?.color : HELPERS[part.type];
  return <i className="dab" style={{ background: color }} />;
}

/** Which filament a part, or else the object or each of its parts, is printed with. */
export function Filaments({ item, part }: { item: Item; part?: Part }) {
  const { filaments } = useApp((s) => s.project);
  const several = item.parts.filter((p) => isPrinted(p.type));
  return (part ? [part] : several.length > 1 ? several : [null]).map((p) => (
    <div key={p?.id ?? 'all'} className="line">
      {p && !part && <span>{p.name}</span>}
      <span className="swatches">
        {filaments.map((f, i) => (
          <button
            key={i}
            type="button"
            className="swatch"
            style={{ background: f.color }}
            aria-label={`Filament ${i + 1}`}
            aria-pressed={slotOf(item, p ?? item.parts[0]) === i}
            onClick={() =>
              act(assignFilament({ objects: [item.id], part: p?.id, filament: i + 1 }))
            }
          />
        ))}
      </span>
    </div>
  ));
}

/** All parts of an object, to pick one. */
export function PartList({ item, close }: { item: Item; close(): void }) {
  return (
    <div className="options">
      {item.parts.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => {
            set({ selection: [item.id], ...picked(p) });
            close();
          }}
        >
          <span>
            <PartDot item={item} part={p} />
            {p.name}
          </span>
          {p.type !== 'part' && (
            <small>
              {isSpot(p) ? `${fillOf(p)} % filled` : KINDS.find((k) => k.id === p.type)!.label}
            </small>
          )}
        </button>
      ))}
    </div>
  );
}

function Kind({ item, part, shape }: { item: Item; part: Part; shape: Shape | null }) {
  const put = (to: { type?: PartType; shape?: Shape }) =>
    act(changePart({ object: item.id, part: part.id, ...to }));
  return (
    <>
      <Options
        label="What it does"
        value={part.type}
        options={KINDS}
        onChange={(type) => put({ type: type as PartType })}
      />
      {shape && (
        <>
          <h3>Shape</h3>
          <Options
            row
            label="Shape"
            value={shape}
            options={SHAPES.map((id) => ({ id, label: SHAPE_NAMES[id] }))}
            onChange={(to) => put({ shape: to as Shape })}
          />
        </>
      )}
    </>
  );
}

function Place({ item, part, close }: { item: Item; part: Part; close(): void }) {
  const { center, size, sides } = frameOf(item, part);
  /** From its middle down to its lowest point. */
  const half = sides.reduce((sum, way, k) => sum + Math.abs(way[2]) * size[k], 0) / 2;
  const to = (change: { size_mm?: Vec3; center_mm?: Vec3 }) =>
    act(changePart({ object: item.id, part: part.id, ...change }));
  const swap = (v: Vec3, i: number, text: string) =>
    v.map((old, k) => (k === i ? Number(text.replace(',', '.')) : old)) as Vec3;
  const show = (v: number) => String(Number(v.toFixed(2)));
  return (
    <>
      <div className="grid3">
        {['Width', 'Depth', 'Height'].map((name, i) => (
          <label key={name}>
            <span>{name}</span>
            <NumberField
              label={name}
              value={show(size[i])}
              unit="mm"
              onCommit={(v) => {
                const size_mm = swap(size, i, v);
                // It grows upwards from where it stands.
                const upright = Math.abs(sides[2][2]) > 0.9999;
                const lift = i === 2 && upright ? (size_mm[2] - size[2]) / 2 : 0;
                to({ size_mm, center_mm: [center[0], center[1], center[2] + lift] });
              }}
            />
          </label>
        ))}
        {['X', 'Y', 'Bottom'].map((name, i) => (
          <label key={name}>
            <span>{name}</span>
            <NumberField
              label={name}
              value={show(i === 2 ? center[2] - half : center[i])}
              unit="mm"
              onCommit={(v) => {
                const center_mm = swap(center, i, v);
                if (i === 2) center_mm[2] += half;
                to({ center_mm });
              }}
            />
          </label>
        ))}
      </div>
      <h3>Turn</h3>
      <div className="grid3">
        {(['x', 'y', 'z'] as const).map((axis) => (
          <button
            key={axis}
            type="button"
            className="soft"
            onClick={() =>
              act(changePart({ object: item.id, part: part.id, rotate: { axis, degrees: 90 } }))
            }
          >
            90° {axis.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="options">
        <button
          type="button"
          onClick={() => {
            set({ tool: 'rotate' });
            close();
          }}
        >
          <span>Turn freely</span>
          <small>with the rings</small>
        </button>
      </div>
    </>
  );
}

export function PartBar({ item, part }: { item: Item; part: Part }) {
  const { project, config } = useSetup();
  const { filaments } = project;
  const shape = useMemo(() => shapeOf(getMesh(part.mesh)), [part.mesh]);
  const size = frameOf(item, part).size.map((v) => v.toFixed(v < 10 ? 1 : 0));
  const own = ownCount(part.settings);
  const supports = [item.settings.enable_support ?? config.enable_support].flat()[0] === '1';
  return (
    <div className="tools" role="toolbar" aria-label="Selected part">
      <Pop
        side="bottom"
        title="What it does"
        label={
          <>
            <PartDot item={item} part={part} />
            {part.name}
          </>
        }
      >
        {() => <Kind item={item} part={part} shape={shape} />}
      </Pop>
      <Pop side="bottom" title="Size and place" label={`${size.join(' × ')} mm`}>
        {(close) => <Place item={item} part={part} close={close} />}
      </Pop>
      {isPrinted(part.type) && (
        <Pop
          side="bottom"
          wide
          label={own ? `${own} own ${own > 1 ? 'settings' : 'setting'}` : 'Settings'}
        >
          {() => <OwnSettings item={item} part={part} />}
        </Pop>
      )}
      {isPrinted(part.type) && filaments.length > 1 && (
        <Pop
          side="bottom"
          title="Colour"
          label={
            <i className="spool" style={{ background: filaments[slotOf(item, part)]?.color }} />
          }
        >
          {() => <Filaments item={item} part={part} />}
        </Pop>
      )}
      {part.type.startsWith('support_') && !supports && (
        <button
          type="button"
          title="Supports are off, so this does nothing yet"
          onClick={() => change({ enable_support: true })}
        >
          Turn supports on
        </button>
      )}
      <button type="button" onClick={() => act(copyPart({}))}>
        Copy
      </button>
      <button type="button" onClick={() => act(deletePart({ object: item.id, part: part.id }))}>
        Delete
      </button>
      <button type="button" onClick={() => set({ part: null, tool: null })}>
        <b>Done</b>
      </button>
    </div>
  );
}
