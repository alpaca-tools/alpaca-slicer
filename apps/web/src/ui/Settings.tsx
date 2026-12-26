/** Every setting there is, for when the sentence is not enough. */
import { type ReactNode, useDeferredValue, useEffect, useRef, useState } from 'react';
import { act } from '../commands/registry.ts';
import { resetSettings, savePresetAs } from '../commands/settings.ts';
import { set, useApp } from '../project/store.ts';
import {
  changedSettings,
  isEditable,
  kindOf,
  relevant,
  searchSettings,
  type Where,
} from '../settings/edit.ts';
import { PAGES } from '../settings/layout.ts';
import { inBrowser } from '../storage.ts';
import { Options, Pop } from './bits.tsx';
import { Field } from './Field.tsx';
import { useSetup } from './use.ts';

type Level = 'simple' | 'advanced' | 'expert';
const LEVELS: Level[] = ['simple', 'advanced', 'expert'];
const KINDS = { print: 'Print', filament: 'Filament', machine: 'Printer' } as const;
const WHERE = { print: 'process', filament: 'filament', machine: 'printer' } as const;

const PRESETS = { print: 'quality', filament: 'filament', machine: 'printer' } as const;

function SavePreset(preset: { kind: 'quality' | 'filament' | 'printer'; filament: number }) {
  return (
    <Pop className="quiet" label="Save preset">
      {(close) => (
        <form
          className="naming"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name'));
            act(savePresetAs({ ...preset, name }));
            close();
          }}
        >
          <label htmlFor="preset-name">Save these {preset.kind} settings as</label>
          <input
            id="preset-name"
            className="text"
            name="name"
            data-first
            required
            pattern=".*\S.*"
            maxLength={80}
            autoComplete="off"
            placeholder="Name"
          />
          <button type="submit" className="primary">
            Save
          </button>
        </form>
      )}
    </Pop>
  );
}

/** Whoever does it with the keyboard goes on at the button that opened it. */
const close = (e?: { detail: number }) => {
  set({ panel: null, settingsQuery: '' });
  if (!e?.detail) setTimeout(() => document.querySelector<HTMLElement>('.side > .plain')?.focus());
};

export function Settings() {
  const open = useApp((s) => s.panel === 'settings');
  return open ? <Panel /> : null;
}

function Panel() {
  const { schema, catalog, project } = useSetup();
  const query = useApp((s) => s.settingsQuery);
  const search = useDeferredValue(query);
  const [level, setLevel] = useState<Level>(
    () => (inBrowser.getItem('alpaca-level') as Level) ?? 'simple',
  );
  const [kind, setKind] = useState<keyof typeof KINDS>('print');
  const [title, setTitle] = useState('Quality');
  const [slot, setSlot] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => inBrowser.setItem('alpaca-level', level), [level]);

  const visible = (k: string) => {
    const def = schema.options[k];
    return (
      isEditable(k, def) &&
      LEVELS.indexOf(def.mode as Level) <= LEVELS.indexOf(level) &&
      relevant(schema, catalog, project, k)
    );
  };
  const pages = PAGES.filter(
    (p) => p.kind === kind && p.groups.some((g) => g.keys.some((k) => visible(k))),
  );
  const page = pages.find((p) => p.title === title) ?? pages[0];
  const where = (k?: string): Where => {
    const w = k ? kindOf(schema.options[k]) : WHERE[kind];
    return w === 'filament'
      ? { kind: w, slot: Math.min(slot, project.filaments.length - 1) }
      : { kind: w };
  };
  const onlyChanged = search.trim() === 'is:changed';
  const changed = changedSettings(project);

  let body: ReactNode;
  if (onlyChanged)
    body = changed.length ? (
      <section>
        {changed.map((c) => (
          <Field key={`${c.key}${c.where.kind}${c.where.slot}`} k={c.key} where={c.where} />
        ))}
        <button type="button" className="quiet" onClick={() => act(resetSettings({}))}>
          Reset all
        </button>
      </section>
    ) : (
      <p className="hint">Nothing differs from the presets.</p>
    );
  else if (search.trim()) {
    const counts = (k: string) => relevant(schema, catalog, project, k);
    const found = searchSettings(schema, search, counts).slice(0, 40);
    body = found.length ? (
      <section>
        {found.map((k) => (
          <Field key={k} k={k} where={where(k)} />
        ))}
      </section>
    ) : (
      <p className="hint">No setting fits “{search}”.</p>
    );
  } else
    body = page.groups.map((g) => {
      const keys = g.keys.filter(visible);
      return keys.length ? (
        <section key={g.title}>
          <h3>{g.title}</h3>
          {keys.map((k) => (
            <Field key={`${k}${slot}`} k={k} where={where()} grouped />
          ))}
        </section>
      ) : null;
    });

  return (
    <aside className="settings" aria-label="All settings">
      <header>
        <input
          ref={input}
          type="search"
          placeholder="Search all settings"
          aria-label="Search all settings"
          value={onlyChanged ? 'is:changed' : query}
          onChange={(e) => set({ settingsQuery: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            if (query) set({ settingsQuery: '' });
            else close();
          }}
        />
        <button type="button" className="icon" aria-label="Close settings" onClick={close}>
          ×
        </button>
      </header>
      {!search.trim() && (
        <nav>
          <Options
            row
            label="Settings of"
            value={kind}
            options={Object.entries(KINDS).map(([id, label]) => ({ id, label }))}
            onChange={(id) => setKind(id as keyof typeof KINDS)}
          />
          {kind === 'filament' && project.filaments.length > 1 && (
            <Options
              row
              label="Filament"
              value={String(slot)}
              options={project.filaments.map((f, i) => ({
                id: String(i),
                label: <i className="spool" style={{ background: f.color }} />,
              }))}
              onChange={(id) => setSlot(Number(id))}
            />
          )}
          <div className="tabs" role="tablist" aria-label="Pages">
            {pages.map((p) => (
              <button
                key={p.title}
                type="button"
                role="tab"
                aria-selected={p === page}
                onClick={() => setTitle(p.title)}
              >
                {p.title}
              </button>
            ))}
          </div>
        </nav>
      )}
      <div className="scroll" key={`${kind}${page.title}`}>
        {body}
      </div>
      <footer>
        <Options
          row
          label="How much to show"
          value={level}
          options={[
            { id: 'simple', label: 'Basics' },
            { id: 'advanced', label: 'More' },
            { id: 'expert', label: 'All' },
          ]}
          onChange={(id) => setLevel(id as Level)}
        />
        <SavePreset kind={PRESETS[kind]} filament={slot + 1} />
        <button
          type="button"
          className="icon fold"
          title="Fold away"
          aria-label="Fold the settings away"
          onClick={close}
        >
          <svg viewBox="0 0 20 20" width={20} height={20} aria-hidden="true">
            <path d="m7.5 4 6 6-6 6" />
          </svg>
        </button>
      </footer>
    </aside>
  );
}
