/** Appears when something is selected: what it is, and what can be done with it. */

import {
  deleteObjects,
  duplicateObjects,
  layFlat,
  mirrorObjects,
  moveToPlate,
  orientObjects,
  placeObject,
  rotateObjects,
  scaleObjects,
  setPrintable,
  splitObject,
} from '../commands/objects.ts';
import { clearPaint, startPainting } from '../commands/paint.ts';
import { act } from '../commands/registry.ts';
import { assignFilament } from '../commands/settings.ts';
import { filamentsIn, slotOf } from '../project/filaments.ts';
import { itemBox, sizeOf } from '../project/meshes.ts';
import { set, useApp } from '../project/store.ts';
import type { Item, Vec3 } from '../project/types.ts';
import { NumberField, Pop } from './bits.tsx';
import { Field } from './Field.tsx';
import { PaintBar } from './PaintBar.tsx';

const AXES = ['x', 'y', 'z'] as const;

function Size({ item }: { item: Item }) {
  const size = sizeOf(itemBox(item));
  const scale = Math.abs(item.scale[0]) * 100;
  return (
    <>
      <div className="grid3">
        {AXES.map((axis, i) => (
          <label key={axis}>
            <span>{['Width', 'Depth', 'Height'][i]}</span>
            <NumberField
              label={['Width', 'Depth', 'Height'][i]}
              value={String(Number(size[i].toFixed(2)))}
              unit="mm"
              onCommit={(v) =>
                act(scaleObjects({ objects: [item.id], to_mm: { axis, size: Number(v) } }))
              }
            />
          </label>
        ))}
      </div>
      <div className="line">
        <span>Scale</span>
        <NumberField
          label="Scale"
          value={`${Number(scale.toFixed(2))}%`}
          onCommit={(v) => {
            const f = Number.parseFloat(v) / scale;
            if (f > 0)
              act(placeObject({ id: item.id, scale: item.scale.map((s) => s * f) as Vec3 }));
          }}
        />
        <button
          type="button"
          className="quiet"
          disabled={item.scale.every((s) => Math.abs(s) === 1)}
          onClick={() =>
            act(placeObject({ id: item.id, scale: item.scale.map(Math.sign) as Vec3 }))
          }
        >
          Original size
        </button>
      </div>
    </>
  );
}

function Turn({ item, close }: { item: Item; close(): void }) {
  const objects = [item.id];
  return (
    <>
      <div className="grid3">
        {AXES.map((axis) => (
          <button
            key={axis}
            type="button"
            className="soft"
            onClick={() => act(rotateObjects({ objects, axis, degrees: 90 }))}
          >
            90° {axis.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="options">
        <button type="button" onClick={() => act(orientObjects({ objects }).then(close))}>
          <span>Find the best side</span>
          <small>least support</small>
        </button>
        <button
          type="button"
          onClick={() => {
            set({ tool: 'face' });
            close();
          }}
        >
          <span>Lay a side flat</span>
          <small>then click it</small>
        </button>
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
        <button type="button" onClick={() => act(layFlat({ objects, side: 'top' }))}>
          <span>Upside down</span>
        </button>
      </div>
    </>
  );
}

/** The filaments an object is printed with. */
function Colors({ item }: { item: Item }) {
  const { filaments } = useApp((s) => s.project);
  return (
    <span className="colors" role="img" aria-label="Colour">
      {filamentsIn([item]).map((n) => (
        <i key={n} className="spool" style={{ background: filaments[n - 1]?.color }} />
      ))}
    </span>
  );
}

/** Which filament the object, or each of its parts, is printed with. */
function Filaments({ item }: { item: Item }) {
  const { filaments } = useApp((s) => s.project);
  return (item.parts.length > 1 ? item.parts : [null]).map((part) => (
    <div key={part?.id ?? 'all'} className="line">
      {part && <span>{part.name}</span>}
      <span className="swatches">
        {filaments.map((f, i) => (
          <button
            key={i}
            type="button"
            className="swatch"
            style={{ background: f.color }}
            aria-label={`Filament ${i + 1}`}
            aria-pressed={slotOf(item, part ?? item.parts[0]) === i}
            onClick={() =>
              act(assignFilament({ objects: [item.id], part: part?.id, filament: i + 1 }))
            }
          />
        ))}
      </span>
    </div>
  ));
}

const PER_OBJECT = [
  'layer_height',
  'wall_loops',
  'sparse_infill_density',
  'sparse_infill_pattern',
  'enable_support',
  'brim_type',
  'top_shell_layers',
  'bottom_shell_layers',
  'ironing_type',
  'fuzzy_skin',
];

export function ObjectTools() {
  const selection = useApp((s) => s.selection);
  const project = useApp((s) => s.project);
  const mode = useApp((s) => s.mode);
  const tool = useApp((s) => s.tool);
  const items = project.items.filter((i) => selection.includes(i.id));
  if (mode !== 'prepare' || !items.length) return null;
  if (tool === 'face')
    return (
      <div className="tools" role="toolbar" aria-label="Lay flat">
        <span>Click the side that should lie on the plate.</span>
        <button type="button" onClick={() => set({ tool: null })}>
          Cancel
        </button>
      </div>
    );
  const one = items.length === 1 ? items[0] : null;
  if (one && tool === 'paint') return <PaintBar item={one} />;
  const { filaments, plates } = project;
  const size = one && sizeOf(itemBox(one)).map((v) => v.toFixed(v < 10 ? 1 : 0));
  return (
    <div className="tools" role="toolbar" aria-label="Selected object">
      {one ? (
        <Pop
          side="bottom"
          label={<span className="title">{size!.join(' × ')} mm</span>}
          title={one.name}
        >
          {() => (
            <>
              <h3>{one.name}</h3>
              <Size item={one} />
            </>
          )}
        </Pop>
      ) : (
        <span className="title">{items.length} objects</span>
      )}
      {one && (
        <Pop side="bottom" label="Turn">
          {(close) => <Turn item={one} close={close} />}
        </Pop>
      )}
      {one && (
        <Pop side="bottom" title="Colour" label={<Colors item={one} />}>
          {(close) => (
            <>
              {filaments.length > 1 && <Filaments item={one} />}
              <div className="options">
                <button type="button" onClick={() => act(startPainting({}).then(close))}>
                  <span>
                    {filaments.length > 1 ? 'Paint with a brush' : 'Paint a second colour'}
                  </span>
                </button>
                {one.parts.some((p) => p.paint.color?.length) && (
                  <button
                    type="button"
                    onClick={() => act(clearPaint({ object: one.id }).then(close))}
                  >
                    <span>Remove all paint</span>
                  </button>
                )}
              </div>
            </>
          )}
        </Pop>
      )}
      <button type="button" onClick={() => act(duplicateObjects({}))}>
        Copy
      </button>
      <button type="button" onClick={() => act(deleteObjects({}))}>
        Delete
      </button>
      <Pop side="bottom" label="…" title="More" wide>
        {(close) => (
          <>
            <div className="options">
              {one && (
                <>
                  <button
                    type="button"
                    onClick={() => act(splitObject({ objects: [one.id] }).then(close))}
                  >
                    <span>Split into separate objects</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => act(mirrorObjects({ objects: [one.id], axis: 'x' }))}
                  >
                    <span>Mirror</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => act(setPrintable({ printable: !items[0].printable }).then(close))}
              >
                <span>{items[0].printable ? 'Leave out of the print' : 'Print it again'}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  act(
                    moveToPlate({
                      number:
                        plates.length === 1
                          ? 2
                          : ((plates.findIndex((p) => p.id === items[0].plate) + 1) %
                              plates.length) +
                            1,
                    }).then(close),
                  )
                }
              >
                <span>
                  {plates.length === 1 ? 'Move to a new plate' : 'Move to the next plate'}
                </span>
              </button>
            </div>
            {one && (
              <details open={Object.keys(one.settings).some((k) => k !== 'extruder')}>
                <summary>Own settings for this object</summary>
                {PER_OBJECT.map((k) => (
                  <Field key={k} k={k} where={{ kind: 'object', object: one.id }} />
                ))}
              </details>
            )}
          </>
        )}
      </Pop>
    </div>
  );
}
