/** ⌘K: every command and every setting, by name. */
import { useEffect, useRef, useState } from 'react';
import { act, commands, execute } from '../commands/registry.ts';
import { set, useApp } from '../project/store.ts';
import { kindOf, placeOf, readable, relevant, searchSettings, valueAt } from '../settings/edit.ts';
import { nameOf } from '../settings/names.ts';
import { About } from './About.tsx';
import { Keys } from './bits.tsx';
import { Field } from './Field.tsx';
import { useSetup } from './use.ts';

export function Palette() {
  const open = useApp((s) => s.palette && s.ready);
  return open ? <Dialog /> : null;
}

/** What people look for most, first. */
const FIRST = [
  'pick_file',
  'open_in_bambu_studio',
  'save_gcode_3mf',
  'save_project',
  'show_layers',
  'all_settings',
  'arrange_objects',
  'orient_objects',
  'undo',
];
const rank = (name: string) => FIRST.indexOf(name) + 1 || 99;

const fold = (s: string) => s.toLowerCase().normalize('NFKD');

function Dialog() {
  const { schema, catalog, project } = useSetup();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [setting, setSetting] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const close = () => set({ palette: false });

  const words = fold(query).split(/\s+/).filter(Boolean);
  const menu = commands()
    .toSorted((a, b) => rank(a.name) - rank(b.name))
    .filter((c) => c.menu && (c.menu.when?.() ?? true))
    .filter((c) => words.every((w) => fold(`${c.menu!.label} ${c.title}`).includes(w)));
  const counts = (k: string) => relevant(schema, catalog, project, k);
  const keys = query.trim() ? searchSettings(schema, query, counts).slice(0, 9) : [];
  const entries = [
    ...menu.map((c) => ({
      id: c.name,
      label: c.menu!.label,
      side: c.menu!.keys ? <Keys keys={c.menu!.keys} /> : null,
      run: () => {
        close();
        act(execute(c, {}));
      },
    })),
    ...keys.map((k) => {
      const def = schema.options[k];
      const v = valueAt(schema, catalog, project, k, { kind: kindOf(def) });
      return {
        id: k,
        label: nameOf(k, def),
        side: (
          <small>
            {placeOf(k)} <b>{readable(def, v.value, v.inherited).slice(0, 28)}</b>
          </small>
        ),
        run: () => setSetting(k),
      };
    }),
  ];
  const at = Math.min(index, entries.length - 1);
  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Do anything"
      onClose={close}
      onClick={(e) => e.target === dialog.current && close()}
    >
      {setting ? (
        <div className="one">
          <Field k={setting} open />
          <button type="button" className="quiet" onClick={() => setSetting(null)}>
            Back to the search
          </button>
        </div>
      ) : (
        <>
          <input
            type="search"
            autoFocus
            placeholder="What do you want to do or change?"
            aria-label="Search commands and settings"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setIndex(Math.min(at + 1, entries.length - 1));
              else if (e.key === 'ArrowUp') setIndex(Math.max(at - 1, 0));
              else if (e.key === 'Enter') entries[at]?.run();
              else return;
              e.preventDefault();
            }}
          />
          <ul>
            {entries.map((e, i) => (
              <li key={e.id}>
                <button
                  type="button"
                  className={i === at ? 'at' : ''}
                  ref={(el) => {
                    if (i === at) el?.scrollIntoView({ block: 'nearest' });
                  }}
                  onPointerMove={() => i !== at && setIndex(i)}
                  onClick={e.run}
                >
                  <span>{e.label}</span>
                  {e.side}
                </button>
              </li>
            ))}
            {!entries.length && <li className="hint">Nothing fits “{query}”.</li>}
          </ul>
          <About />
        </>
      )}
    </dialog>
  );
}
