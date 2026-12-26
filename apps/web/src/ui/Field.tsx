/** One setting: its name, a control that fits its type, and on demand what it does. */
import { useState } from 'react';
import { kindOf, readable, valueAt, type Where } from '../settings/edit.ts';
import { labelOf, nameOf } from '../settings/names.ts';
import { entryType } from '../settings/values.ts';
import { NumberField, Switch } from './bits.tsx';
import { change, reset, useSetup } from './use.ts';

const STEPS: Array<[RegExp, number]> = [
  [
    /layer_height|line_width|_gap$|_distance|compensation|thickness|flow|retraction_length|z_hop/,
    0.02,
  ],
  [/temp/, 5],
  [/acceleration/, 500],
  [/speed/, 10],
  [/density/, 5],
];

export function Control({ k, where }: { k: string; where?: Where }) {
  const { schema, catalog, project } = useSetup();
  const def = schema.options[k];
  const w = where ?? { kind: kindOf(def) };
  const { value, inherited } = valueAt(schema, catalog, project, k, w);
  const label = nameOf(k, def);
  const put = (v: string | boolean) => change({ [k]: v }, w);
  const type = entryType(def.type);
  if (type === 'bool' && inherited === undefined)
    return <Switch bare on={value === '1'} label={label} onChange={put} />;
  const choices = type === 'bool' ? ['1', '0'] : type === 'enum' ? def.enumValues : null;
  if (choices)
    return (
      <select aria-label={label} value={value} onChange={(e) => put(e.target.value)}>
        {inherited !== undefined && <option value="nil">{readable(def, 'nil', inherited)}</option>}
        {choices.map((v) => (
          <option key={v} value={v}>
            {readable(def, v)}
          </option>
        ))}
      </select>
    );
  if (type === 'int' || type === 'float' || type === 'percent' || type === 'floatOrPercent') {
    const step =
      type === 'int' ? 1 : (STEPS.find(([p]) => p.test(k))?.[1] ?? (type === 'percent' ? 5 : 0.1));
    const unit = def.sidetext.replace(/^(.*) or %$/, '$1');
    return (
      <NumberField
        value={value === 'nil' ? '' : value}
        fallback={inherited}
        unit={unit}
        step={step}
        label={label}
        onCommit={(v) => put(v || 'nil')}
      />
    );
  }
  if (def.multiline || value.includes('\n') || /gcode$/.test(k))
    return (
      <textarea
        aria-label={label}
        rows={4}
        spellCheck={false}
        defaultValue={value}
        key={value}
        onBlur={(e) => e.target.value !== value && put(e.target.value)}
      />
    );
  return (
    <input
      className="text"
      aria-label={label}
      defaultValue={value}
      key={value}
      spellCheck={false}
      onBlur={(e) => e.target.value !== value && put(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

interface FieldProps {
  k: string;
  where?: Where;
  /** With its explanation. */
  open?: boolean;
  /** Under the heading of its group, so that a short name will do. */
  grouped?: boolean;
}

export function Field({ k, where, open, grouped }: FieldProps) {
  const { schema, catalog, project } = useSetup();
  const def = schema.options[k];
  const w = where ?? { kind: kindOf(def) };
  const [about, setAbout] = useState(open ?? false);
  const { changed, before, inherited } = valueAt(schema, catalog, project, k, w);
  return (
    <div
      className={`field${changed ? ' changed' : ''}${def.multiline || /gcode$/.test(k) ? ' tall' : ''}`}
    >
      <button type="button" className="name" aria-expanded={about} onClick={() => setAbout(!about)}>
        {(grouped ? labelOf : nameOf)(k, def)}
      </button>
      <Control k={k} where={w} />
      {changed && (
        <button
          type="button"
          className="reset"
          title={`Back to ${readable(def, before, inherited) || 'empty'}`}
          aria-label={`Reset ${nameOf(k, def)}`}
          onClick={() => reset([k], w)}
        >
          ↺
        </button>
      )}
      {about && def.tooltip && <p className="about">{def.tooltip}</p>}
    </div>
  );
}
