import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { openBytes, openExample, removePlate, showPlate, undo } from '../commands/objects.ts';
import { act, command, commands, execute } from '../commands/registry.ts';
import { app, itemsOn, notify, set, useApp } from '../project/store.ts';
import { mountViewer, unmountViewer, viewer, viewerProblem } from '../viewer/viewer.ts';
import { About, GitHub } from './About.tsx';
import { isMac, Keys, useKey } from './bits.tsx';
import { cutKey } from './CutBar.tsx';
import { LayerSlider, ViewSwitch } from './Layers.tsx';
import { AddMcp } from './Mcp.tsx';
import { ObjectTools } from './ObjectTools.tsx';
import { paintKey } from './PaintBar.tsx';
import { Palette } from './Palette.tsx';
import { PrintDialog } from './Printers.tsx';
import { Actions, Result } from './Result.tsx';
import { Sentence } from './Sentence.tsx';
import { Settings } from './Settings.tsx';
import { leaveSpots, spotKey } from './SpotBar.tsx';
import { contrast, inkOn, visibleOn } from './use.ts';

const TYPES = '.3mf,.stl,.obj';

async function openFiles(files: Iterable<File>) {
  const list = await Promise.all(
    [...files].map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  if (list.length) await openBytes(list);
}

const pickFile = command({
  name: 'pick_file',
  title: 'Open file',
  description: 'Opens the file dialog.',
  input: z.object({}),
  effect: 'modifies',
  agent: false,
  menu: { label: 'Open file', keys: 'mod+o' },
  run() {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = TYPES;
    input.onchange = () => act(openFiles(input.files ?? []));
    input.click();
  },
});

for (const [name, label, keys] of [
  ['top', 'Look from above', '1'],
  ['front', 'Look from the front', '2'],
  ['right', 'Look from the right', '3'],
  ['iso', 'Look from the corner', '0'],
] as const)
  command({
    name: `view_${name}`,
    title: label,
    description: label,
    input: z.object({}),
    effect: 'none',
    agent: false,
    menu: { label, keys },
    run: () => viewer()?.view(name),
  });

command({
  name: 'all_settings',
  title: 'All settings',
  description: 'Opens the panel with all settings.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: { label: 'All settings', keys: 'mod+,' },
  run: () => set((s) => ({ panel: s.panel ? null : 'settings', settingsQuery: '' })),
});

function hotkey(e: KeyboardEvent) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    set((s) => ({ palette: !s.palette }));
    return;
  }
  const el = e.target as HTMLElement;
  const typing = el.closest('input:not([type=range]), textarea, select, dialog, [popover]');
  if (e.key === 'Escape' && !typing) {
    if (app().tool === 'strengthen') return leaveSpots();
    set((s) =>
      s.tool
        ? { tool: null }
        : s.part
          ? { part: null }
          : s.selection.length
            ? { selection: [] }
            : { panel: null },
    );
    return;
  }
  if (!typing && app().tool === 'paint' && app().mode === 'prepare' && paintKey(e)) return;
  if (!typing && (cutKey(e) || spotKey(e))) return e.preventDefault();
  const name = [
    mod && 'mod',
    e.shiftKey && 'shift',
    e.key.toLowerCase().replace('delete', 'backspace'),
  ]
    .filter(Boolean)
    .join('+');
  // In a menu the shortcuts with a modifier still work; in a text field undo is the field's own.
  const text = el.closest('input:not([type=range], [type=radio], [type=checkbox]), textarea');
  if (typing && !(mod && (/^mod\+[spro,]$/.test(name) || (!text && /z$/.test(name))))) return;
  // Tab moves the focus as everywhere, unless nothing has it.
  if (name === 'tab' && document.activeElement !== document.body) return;
  const hit = commands().find((c) => c.menu?.keys === name && (c.menu.when?.() ?? true));
  if (!hit) return;
  e.preventDefault();
  act(execute(hit, {}));
}

function Notice() {
  const notice = useApp((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => set({ notice: null }), notice.error ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  return (
    <div
      className={`notice${notice.error ? ' error' : ''}`}
      role={notice.error ? 'alert' : 'status'}
    >
      <span>{notice.text}</span>
      {notice.undo && (
        <button type="button" onClick={() => act(undo({}).then(() => set({ notice: null })))}>
          Undo
        </button>
      )}
      <button
        type="button"
        className="icon"
        aria-label="Close"
        onClick={() => set({ notice: null })}
      >
        ×
      </button>
    </div>
  );
}

function Plates() {
  const plates = useApp((s) => s.project.plates);
  const plate = useApp((s) => s.plate);
  if (plates.length < 2) return null;
  return (
    <div className="plates" role="tablist" aria-label="Plates">
      {plates.map((p, i) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          aria-selected={p.id === plate}
          title={p.name || `Plate ${i + 1}`}
          onClick={() => act(showPlate({ number: i + 1 }))}
          onAuxClick={() => act(removePlate({ number: i + 1 }))}
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}

function Start() {
  return (
    <div className="start">
      <h1>Drop a 3D file on the plate.</h1>
      <p>
        3MF, STL or OBJ. It stays on this computer: the slicing happens right here in the browser.
      </p>
      <div className="ways">
        <button type="button" className="primary" onClick={() => act(pickFile({}))}>
          Open file
        </button>
        <button type="button" className="plain" onClick={() => act(openExample({}))}>
          Try it with an alpaca
        </button>
      </div>
    </div>
  );
}

/** The interface takes its colour from the filament that is loaded. */
function useFilamentColor() {
  const color = useApp((s) => s.project.filaments[0]?.color ?? '#FF6A3D');
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    const ink = dark ? '#f1eefb' : '#1f1a38';
    const back = dark ? '#1b1730' : '#e6e4f0';
    const thread = visibleOn(color, back, ink);
    // White on white is no button: such a filament leaves it to the ink.
    const button = contrast(color, back) < 1.9 ? ink : color;
    style.setProperty('--thread', thread);
    style.setProperty('--button', button);
    style.setProperty('--on-button', inkOn(button));
    viewer()?.setInk(ink);
  }, [color, dark]);
}

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const ready = useApp((s) => s.ready);
  const failure = useApp((s) => s.failure);
  const name = useApp((s) => s.project.name);
  const nothing = useApp((s) => !s.project.items.length);
  const here = useApp((s) => itemsOn(s.project, s.plate).length > 0);
  const [over, setOver] = useState(false);
  useKey(hotkey);

  useEffect(() => {
    if (!ready || !canvas.current) return;
    const v = mountViewer(canvas.current);
    if (!v) return notify(viewerProblem()!, { error: true });
    const watch = new ResizeObserver(() => v.setInset(bottom.current?.offsetHeight ?? 0));
    viewer()?.setInk(getComputedStyle(document.body).color);
    if (bottom.current) watch.observe(bottom.current);
    return () => {
      watch.disconnect();
      unmountViewer();
    };
  }, [ready]);
  useFilamentColor();
  const beside = useApp((s) => s.panel !== null);
  useEffect(() => {
    if (ready)
      viewer()?.setInset(bottom.current?.offsetHeight ?? 0, beside && innerWidth > 820 ? 432 : 0);
  }, [ready, beside]);

  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (files(e) && ++depth) setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (files(e) && --depth <= 0) setOver(false);
    };
    const hover = (e: DragEvent) => files(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      act(openFiles(e.dataTransfer!.files));
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', hover);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', hover);
      removeEventListener('drop', drop);
    };
  }, []);

  if (failure)
    return (
      <main className="failure">
        <h1>{failure}</h1>
      </main>
    );
  return (
    <main className={`${over ? 'over' : ''}${beside ? ' beside' : ''}`}>
      <canvas ref={canvas} aria-label="The build plate" />
      {ready && (
        <>
          <header className="top">
            <button
              type="button"
              className="brand"
              title="Commands"
              onClick={() => set({ palette: true })}
            >
              <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" width={34} height={34} />
              <span>{name || 'Alpaca Slicer'}</span>
            </button>
            <ObjectTools />
            <div className="right">
              <Plates />
              <ViewSwitch />
              {!nothing && (
                <button type="button" className="plain" onClick={() => act(pickFile({}))}>
                  Open
                </button>
              )}
              <AddMcp />
              <button type="button" className="plain search" onClick={() => set({ palette: true })}>
                Search <Keys keys="mod+k" />
              </button>
              <GitHub />
            </div>
          </header>
          <LayerSlider />
          <Settings />
          <div className="bottom" ref={bottom}>
            <div className="words">
              {here ? (
                <>
                  <Sentence />
                  <Result />
                </>
              ) : (
                <Start />
              )}
            </div>
            {!here && <About />}
            {here && (
              <div className="side">
                {!beside && (
                  <button
                    type="button"
                    className="plain"
                    onClick={() => set({ panel: 'settings', settingsQuery: '' })}
                  >
                    All settings
                  </button>
                )}
                <Actions />
              </div>
            )}
          </div>
          <Palette />
          <PrintDialog />
          <Notice />
        </>
      )}
    </main>
  );
}
