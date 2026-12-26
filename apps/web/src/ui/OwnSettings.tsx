/** The settings that an object, or one part of it, has for itself. */
import { useState } from 'react';
import type { Item, Part } from '../project/types.ts';
import { isEditable, mayOwn, placeOf, type Where } from '../settings/edit.ts';
import { nameOf } from '../settings/names.ts';
import { Finder } from './bits.tsx';
import { Field } from './Field.tsx';
import { useSetup } from './use.ts';

/** What people change for one object or area, most of the time. */
const USUAL = [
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

export const ownCount = (settings: Record<string, string>): number =>
  Object.keys(settings).filter((k) => k !== 'extruder').length;

export function OwnSettings({ item, part }: { item: Item; part?: Part }) {
  const { schema } = useSetup();
  const [added, setAdded] = useState<string[]>([]);
  const [finding, setFinding] = useState(false);
  const may = (k: string) => {
    const def = schema.options[k];
    return isEditable(k, def) && mayOwn(def, !!part);
  };
  const own = Object.keys((part ?? item).settings).filter((k) => k !== 'extruder');
  const shown = [...new Set([...USUAL, ...own, ...added])].filter(may);
  const where: Where = { kind: 'object', object: item.id, part: part?.id };
  if (finding)
    return (
      <Finder
        placeholder="Search settings"
        value={null}
        options={Object.keys(schema.options)
          .filter((k) => may(k) && !shown.includes(k))
          .map((k) => ({
            id: k,
            label: nameOf(k, schema.options[k]),
            note: placeOf(k),
            text: `${nameOf(k, schema.options[k])} ${placeOf(k)} ${k}`,
          }))}
        onChange={(k) => {
          setAdded([...added, k]);
          setFinding(false);
        }}
      />
    );
  return (
    <>
      {shown.map((k) => (
        <Field key={k} k={k} where={where} />
      ))}
      <button type="button" className="quiet" onClick={() => setFinding(true)}>
        Another setting
      </button>
    </>
  );
}
