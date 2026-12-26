/** Small building blocks: popovers, fields, lists. */
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { hex, ramp } from '../viewer/colors.ts';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export function Keys({ keys }: { keys: string }) {
  const names: Record<string, string> = {
    mod: isMac ? '⌘' : 'Ctrl',
    shift: isMac ? '⇧' : 'Shift',
    backspace: '⌫',
    tab: 'Tab',
  };
  const parts = keys.split('+').map((k) => names[k] ?? k.toUpperCase());
  return <kbd>{parts.join(isMac ? '' : '+')}</kbd>;
}

interface PopProps {
  label: ReactNode;
  className?: string;
  title?: string;
  wide?: boolean;
  side?: 'top' | 'bottom' | 'left';
  children: (close: () => void) => ReactNode;
}

/** A button that unfolds something next to itself. Closes on Escape and on a click elsewhere. */
export function Pop({ label, className = '', title, wide, side = 'top', children }: PopProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => panel.current?.hidePopover();

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const p = panel.current;
      const b = button.current;
      if (!p || !b) return;
      const r = b.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = p;
      const gap = 10;
      const edge = 12;
      const inside = (v: number, size: number, all: number) =>
        Math.max(edge, Math.min(v, all - size - edge));
      if (side === 'left' && r.left - gap - w >= edge) {
        p.style.left = `${r.left - gap - w}px`;
        p.style.top = `${inside(r.top - 14, h, innerHeight)}px`;
        return;
      }
      const x = inside(r.left - 14, w, innerWidth);
      // Above the whole sentence, so that it stays readable.
      const line = b.closest('.sentence')?.getBoundingClientRect().top ?? r.top;
      const above = line - gap - h;
      const below = r.bottom + gap;
      const up =
        side === 'top'
          ? above >= edge || below + h > innerHeight - edge
          : below + h > innerHeight - edge;
      p.style.left = `${x}px`;
      p.style.top = `${Math.max(edge, up ? above : below)}px`;
    };
    place();
    const watch = new ResizeObserver(place);
    if (panel.current) watch.observe(panel.current);
    addEventListener('resize', place);
    const first = panel.current?.querySelector<HTMLElement>(
      '[data-first], input, button, [tabindex="0"]',
    );
    first?.focus({ preventScroll: true });
    return () => {
      watch.disconnect();
      removeEventListener('resize', place);
    };
  }, [open, side]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        title={title}
        popoverTarget={id}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {label}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        className={`pop${wide ? ' wide' : ''}`}
        // Before, not after: otherwise it shows empty and in the wrong place for a moment.
        onBeforeToggle={(e) => setOpen(e.newState === 'open')}
      >
        {open && children(close)}
      </div>
    </>
  );
}

interface NumberProps {
  value: string;
  unit?: string;
  step?: number;
  label: string;
  /** What counts as long as the field is empty. */
  fallback?: string;
  onCommit(value: string): void;
}

/** Takes numbers and percentages. Arrow keys step, Enter and leaving the field apply. */
export function NumberField({ value, unit, step = 1, label, fallback, onCommit }: NumberProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const percent = (value || fallback || '').endsWith('%');
  const shown = draft ?? value.replace('%', '');
  const hint = fallback?.replace('%', '');
  const apply = (text: string) => {
    setDraft(null);
    const t = text.trim();
    if (!t && fallback !== undefined && value) onCommit('');
    if (!t) return;
    const next = percent && !t.endsWith('%') ? `${t}%` : t;
    if (next !== value) onCommit(next);
  };
  const bump = (by: number) => {
    const n = Number.parseFloat((shown || hint || '').replace(',', '.'));
    if (!Number.isFinite(n)) return;
    apply(String(Number((n + by).toFixed(4))));
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') apply(e.currentTarget.value);
    else if (e.key === 'Escape' && draft !== null) {
      setDraft(null);
      e.stopPropagation();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      bump((e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
    }
  };
  const suffix = percent ? '%' : unit;
  return (
    <span className="number">
      <input
        inputMode="decimal"
        aria-label={label}
        value={shown}
        placeholder={hint}
        style={{ width: `${Math.max(3, (shown || hint || '').length) + 0.6}ch` }}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => draft !== null && apply(e.target.value)}
        onKeyDown={key}
      />
      {suffix && <span className="unit">{suffix}</span>}
    </span>
  );
}

export function Stepper({
  value,
  min,
  max,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  onChange(v: number): void;
}) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button
        type="button"
        aria-label="Fewer"
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output>{value}</output>
      <button
        type="button"
        data-first
        aria-label="More"
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

export function Switch({
  on,
  label,
  onChange,
  bare,
}: {
  on: boolean;
  label: string;
  onChange(on: boolean): void;
  bare?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!on)}
    >
      {!bare && <span>{label}</span>}
      <i />
    </button>
  );
}

/** What the colours of the layer view mean, from little to much. */
export function Ramp({ from, to }: { from: string; to: string }) {
  const stops = Array.from({ length: 9 }, (_, i) => hex(ramp(i / 8)));
  return (
    <div className="ramp">
      <i style={{ background: `linear-gradient(90deg, ${stops.join()})` }} />
      <span>{from}</span>
      <span>{to}</span>
    </div>
  );
}

export interface Option {
  id: string;
  label: ReactNode;
  note?: ReactNode;
}

/** One of several; arrow keys move. */
export function Options({
  options,
  value,
  onChange,
  label,
  row,
}: {
  options: Option[];
  value: string | null;
  onChange(id: string): void;
  label: string;
  row?: boolean;
}) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
    all[
      (all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length
    ]?.focus();
  };
  return (
    <div
      className={row ? 'segments' : 'options'}
      role="radiogroup"
      aria-label={label}
      onKeyDown={move}
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          data-first={o.id === value || undefined}
          onClick={() => onChange(o.id)}
        >
          <span>{o.label}</span>
          {o.note && <small>{o.note}</small>}
        </button>
      ))}
    </div>
  );
}

/** A long list with a search field. */
export function Finder({
  options,
  value,
  onChange,
  placeholder,
}: {
  options: Array<Option & { text: string }>;
  value: string | null;
  onChange(id: string): void;
  placeholder: string;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = options.filter((o) => words.every((w) => o.text.toLowerCase().includes(w)));
  useEffect(() => {
    list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'center' });
  }, []);
  return (
    <div className="finder">
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && found[0]) onChange(found[0].id);
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            list.current?.querySelector<HTMLElement>('button')?.focus();
          }
        }}
      />
      <div ref={list} className="scroll">
        <Options
          options={found.slice(0, 200)}
          value={value}
          onChange={onChange}
          label={placeholder}
        />
        {!found.length && <p className="hint">Nothing fits “{query}”.</p>}
      </div>
    </div>
  );
}

export function useKey(handler: (e: globalThis.KeyboardEvent) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => latest.current(e);
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);
}
