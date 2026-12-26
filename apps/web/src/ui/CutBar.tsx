/** Takes the place of the toolbar while someone sets up a cut: where, what to keep, and how it holds. */
import { cutFace, cutNow, cutRange, cutting, moveCut, setCut, turnCut } from '../commands/cut.ts';
import { act } from '../commands/registry.ts';
import { CONNECTOR_SHAPES, type ConnectorShape, sidesOf } from '../project/cut.ts';
import type { ConnectorType } from '../project/section.ts';
import { app, type Cut, set, useApp } from '../project/store.ts';
import type { Item, Vec3 } from '../project/types.ts';
import { NumberField, Options, Pop, Switch } from './bits.tsx';

const WAYS: Array<{ id: string; label: string; note: string; normal: Vec3 }> = [
  { id: 'z', label: 'Top and bottom', note: 'Z', normal: [0, 0, 1] },
  { id: 'x', label: 'Left and right', note: 'X', normal: [1, 0, 0] },
  { id: 'y', label: 'Front and back', note: 'Y', normal: [0, 1, 0] },
];

const TYPES: Record<ConnectorType, { label: string; note: string; many: string; one: string }> = {
  pin: { label: 'Loose pins', note: 'printed beside it', many: 'pins', one: 'pin' },
  peg: { label: 'Pegs', note: 'on the lower half', many: 'pegs', one: 'peg' },
  snap: { label: 'Snaps', note: 'click into place', many: 'snaps', one: 'snap' },
};

const SHAPES: Record<ConnectorShape, string> = {
  round: 'Round',
  square: 'Square',
  hexagon: 'Six sides',
  triangle: 'Three sides',
};

const number = (text: string) => Number(text.replace(',', '.'));
const show = (v: number) => String(Number(v.toFixed(2)));

/** The keys that mean something else while cutting. True when it was one of them. */
export function cutKey(e: KeyboardEvent): boolean {
  const item = cutting();
  if (!item || e.metaKey || e.ctrlKey || e.altKey) return false;
  const free = document.activeElement === document.body;
  const way = WAYS.find((w) => w.id === e.key);
  const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
  if (way) turnCut(way.normal, false);
  else if (step && free) moveCut(cutRange(item, app().cut).at + step * (e.shiftKey ? 10 : 1));
  else if (e.key === 'Enter' && free) act(cutNow());
  else return false;
  return true;
}

function Where({ cut, close }: { cut: Cut; close(): void }) {
  const now = cut.tilted
    ? 'tilted'
    : WAYS.find((w) => w.normal.every((v, i) => v === cut.plane.normal[i]))?.id;
  return (
    <Options
      label="Direction"
      value={now ?? null}
      options={[...WAYS, { id: 'tilted', label: 'Tilted', note: 'with the rings' }]}
      onChange={(id) => {
        const way = WAYS.find((w) => w.id === id);
        turnCut(way?.normal ?? cut.plane.normal, !way);
        close();
      }}
    />
  );
}

function Keep({ cut }: { cut: Cut }) {
  const { above, below } = sidesOf(cut.plane);
  const half = (side: string) => `Only the ${side}`;
  return (
    <>
      <Options
        label="What to keep"
        value={cut.together ? 'together' : cut.keep}
        options={[
          { id: 'both', label: 'Both halves' },
          { id: 'above', label: half(above) },
          { id: 'below', label: half(below) },
          { id: 'together', label: 'One object', note: 'with two parts' },
        ]}
        onChange={(id) =>
          setCut(
            id === 'together' ? { together: true } : { together: false, keep: id as Cut['keep'] },
          )
        }
      />
      {!cut.together && (
        <Switch on={cut.lay} label="Lay them on the cut" onChange={(lay) => setCut({ lay })} />
      )}
    </>
  );
}

function Connections({ item, cut }: { item: Item; cut: Cut }) {
  const { fitted } = cutFace(item, cut);
  const put = (key: 'size' | 'depth', text: string) => {
    const v = number(text);
    if (v > 0) setCut({ [key]: v });
    else setCut({ [key]: null });
  };
  return (
    <>
      <Options
        label="Connectors"
        value={cut.type ?? 'none'}
        options={[
          { id: 'none', label: 'None' },
          ...Object.entries(TYPES).map(([id, { label, note }]) => ({ id, label, note })),
        ]}
        onChange={(id) =>
          setCut(
            id === 'none'
              ? { type: null, places: null, size: null, depth: null }
              : { type: id as ConnectorType },
          )
        }
      />
      {cut.type && (
        <>
          <h3>Size and shape</h3>
          <div className="grid3">
            <label>
              <span>Width</span>
              <NumberField
                label="Width"
                unit="mm"
                value={cut.size ? show(cut.size) : ''}
                fallback={fitted ? show(fitted.radius * 2) : ''}
                onCommit={(v) => put('size', v)}
              />
            </label>
            <label>
              <span>Depth</span>
              <NumberField
                label="Depth"
                unit="mm"
                value={cut.depth ? show(cut.depth) : ''}
                fallback={fitted ? show(fitted.depth) : ''}
                onCommit={(v) => put('depth', v)}
              />
            </label>
            <label>
              <span>Gap</span>
              <NumberField
                label="Gap"
                unit="mm"
                step={0.05}
                value={show(cut.gap)}
                onCommit={(v) => setCut({ gap: Math.max(0, Math.min(1, number(v) || 0)) })}
              />
            </label>
          </div>
          {cut.type !== 'snap' && (
            <Options
              row
              label="Shape"
              value={cut.shape}
              options={CONNECTOR_SHAPES.map((id) => ({
                id,
                label: <i className={`shape ${id}`} role="img" aria-label={SHAPES[id]} />,
              }))}
              onChange={(id) => setCut({ shape: id as ConnectorShape })}
            />
          )}
          <p className="hint">
            {fitted
              ? 'Click on the cut to add one, click on one to remove it, or drag it.'
              : 'None of this size fits here. Try thinner ones, or cut somewhere else.'}
          </p>
          {cut.places && (
            <button
              type="button"
              className="quiet"
              onClick={() => setCut({ places: null, size: null })}
            >
              Spread them evenly again
            </button>
          )}
        </>
      )}
    </>
  );
}

export function CutBar({ item }: { item: Item }) {
  const cut = useApp((s) => s.cut);
  const { fitted } = cutFace(item, cut);
  const { at } = cutRange(item, cut);
  const way = cut.tilted
    ? 'Tilted'
    : WAYS.find((w) => w.normal.every((v, i) => v === cut.plane.normal[i]))?.label;
  const { above, below } = sidesOf(cut.plane);
  const count = fitted?.places.length ?? 0;
  const type = cut.type && TYPES[cut.type];
  return (
    <div className="tools" role="toolbar" aria-label="Cut">
      <Pop side="bottom" title="Direction" label={way}>
        {(close) => <Where cut={cut} close={close} />}
      </Pop>
      <NumberField
        label="Place of the cut"
        value={show(Math.round(at * 10) / 10)}
        unit="mm"
        onCommit={(v) => moveCut(number(v))}
      />
      <Pop
        side="bottom"
        title="What to keep"
        label={
          cut.together
            ? 'One object'
            : cut.keep === 'both'
              ? 'Both halves'
              : `Only the ${cut.keep === 'above' ? above : below}`
        }
      >
        {() => <Keep cut={cut} />}
      </Pop>
      {!cut.together && (
        <Pop
          side="bottom"
          title="Connectors"
          label={
            type
              ? `${count || 'No room for'} ${count === 1 ? type.one : type.many}`
              : 'No connectors'
          }
        >
          {() => <Connections item={item} cut={cut} />}
        </Pop>
      )}
      <button type="button" className="go" onClick={() => act(cutNow())}>
        Cut
      </button>
      <button type="button" onClick={() => set({ tool: null })}>
        Cancel
      </button>
    </div>
  );
}
