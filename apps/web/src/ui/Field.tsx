/** One setting: its name, a control that fits its type, and on demand what it does. */
import { useState } from 'react';
import { choiceLabel, kindOf, labelOf, valueAt, type Where } from '../settings/edit.ts';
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
  const { value } = valueAt(schema, catalog, project, k, w);
  const label = labelOf(k, def);
  const put = (v: string | boolean) => change({ [k]: v }, w);
  const type = entryType(def.type);
  if (type === 'bool') return <Switch bare on={value === '1'} label={label} onChange={put} />;
  if (type === 'enum' && def.enumValues)
    return (
      <select aria-label={label} value={value} onChange={(e) => put(e.target.value)}>
        {def.enumValues.map((v) => (
          <option key={v} value={v}>
            {choiceLabel(def, v)}
          </option>
        ))}
      </select>
    );
  if (type === 'int' || type === 'float' || type === 'percent' || type === 'floatOrPercent') {
    const step =
      type === 'int' ? 1 : (STEPS.find(([p]) => p.test(k))?.[1] ?? (type === 'percent' ? 5 : 0.1));
    const unit = def.sidetext.replace(/^(.*) or %$/, '$1');
    return <NumberField value={value} unit={unit} step={step} label={label} onCommit={put} />;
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

export function Field({ k, where, open }: { k: string; where?: Where; open?: boolean }) {
  const { schema, catalog, project } = useSetup();
  const def = schema.options[k];
  const w = where ?? { kind: kindOf(def) };
  const [about, setAbout] = useState(open ?? false);
  const { changed, before } = valueAt(schema, catalog, project, k, w);
  const type = entryType(def.type);
  return (
    <div
      className={`field${changed ? ' changed' : ''}${def.multiline || /gcode$/.test(k) ? ' tall' : ''}`}
    >
      <button type="button" className="name" aria-expanded={about} onClick={() => setAbout(!about)}>
        {labelOf(k, def)}
      </button>
      <Control k={k} where={w} />
      {changed && (
        <button
          type="button"
          className="reset"
          title={`Back to ${type === 'enum' ? choiceLabel(def, before) : type === 'bool' ? (before === '1' ? 'on' : 'off') : before || 'empty'}`}
          aria-label={`Reset ${labelOf(k, def)}`}
          onClick={() => reset([k], w)}
        >
          ↺
        </button>
      )}
      {about && def.tooltip && <p className="about">{def.tooltip}</p>}
    </div>
  );
}
