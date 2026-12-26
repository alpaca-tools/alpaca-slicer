/** Why a plate can't be sliced, in plain words, and the way out where there is one. */

import { startCutting } from '../commands/cut.ts';
import { arrange } from '../commands/objects.ts';
import { allowMixedTemperatures } from '../commands/print.ts';
import { act } from '../commands/registry.ts';
import { changeSettings, choosePlateType } from '../commands/settings.ts';
import type { Config, Schema } from '../engine/types.ts';
import { bedOf, isOutside, isTooLarge } from '../project/import.ts';
import { itemsOn, useApp } from '../project/store.ts';
import type { Project } from '../project/types.ts';
import { choiceLabel } from '../settings/edit.ts';
import { PLATE_TEMPERATURE } from '../settings/names.ts';
import { at, list } from '../settings/values.ts';
import { shortFilament, useSetup } from './use.ts';

interface Explained {
  text: string;
  fix?: { label: string; go: () => void };
}

/** The engine has a line for each object that hardly touches the plate. */
const HOVERS = /^(?:(.*): )?One object has an empty first layer/gim;
const UNFIT = /^Plate \d+: .+ does not support filament (\d+)/i;
const USUAL_PLATE = 'Textured PEI Plate';

function explain(
  message: string,
  project: Project,
  plate: string,
  config: Config,
  schema: Schema,
): Explained {
  const items = itemsOn(project, plate);
  const bed = bedOf(config);
  if (/nozzle temperatures are incompatible/i.test(message))
    return {
      text: 'These filaments need different nozzle temperatures, so printing them together can clog the nozzle.',
      fix: { label: 'Print them together anyway', go: () => act(allowMixedTemperatures({})) },
    };
  if (/too close to others/i.test(message))
    return {
      text: 'To print one object after the other, the print head needs more room between them.',
      fix: { label: 'Move them apart', go: () => act(arrange({})) },
    };
  const hovers = [...message.matchAll(HOVERS)].map((m) => m[1] ?? 'This object');
  if (hovers.length)
    return {
      text: `${hovers.join(', ')} hardly touch${hovers.length > 1 ? '' : 'es'} the plate, so there is nothing to print in the first layer.`,
      ...(at(config.enable_support) !== '1' && {
        fix: {
          label: 'Turn on supports',
          go: () => act(changeSettings({ settings: { enable_support: true } })),
        },
      }),
    };
  if (/outside the printable area|maximum print height/i.test(message)) {
    const outside = items.filter((i) => i.printable && isOutside(i, bed));
    const large = outside.find((i) => isTooLarge(i, bed));
    if (large)
      return {
        text: `${large.name} is too large for a build space of ${bed.width} × ${bed.depth} × ${bed.height} mm.`,
        fix: {
          label: 'Cut it in two',
          go: () => {
            useApp.setState({ mode: 'prepare', selection: [large.id], part: null });
            act(startCutting({}));
          },
        },
      };
    if (outside.length)
      return {
        text: `${outside.map((i) => i.name).join(', ')} stick${outside.length > 1 ? '' : 's'} out over the edge of what the printer can reach.`,
        fix: {
          label: `Move ${outside.length > 1 ? 'them' : 'it'} back`,
          go: () => act(arrange({})),
        },
      };
  }
  const unfit = message.match(UNFIT);
  if (unfit) {
    const filament = project.filaments[Number(unfit[1]) - 1]?.preset;
    const fits = (plate: string) => {
      const heat = list(config[PLATE_TEMPERATURE[plate]]).map(Number);
      return heat.length > 0 && heat.every((t) => t > 0);
    };
    const label = (plate: string) => choiceLabel(schema.options.curr_bed_type, plate);
    const other = [USUAL_PLATE, ...Object.keys(PLATE_TEMPERATURE)].find(fits);
    return {
      text: `${filament ? shortFilament(filament) : 'This filament'} can’t be printed on the ${label(project.bedType)}.`,
      ...(other && {
        fix: {
          label: `Use the ${label(other)}`,
          go: () => act(choosePlateType({ plate_type: other })),
        },
      }),
    };
  }
  return { text: message };
}

export function Problem({ message }: { message: string }) {
  const { project, config, schema } = useSetup();
  const plate = useApp((s) => s.plate);
  const { text, fix } = explain(message, project, plate, config, schema);
  return (
    <div className="result problem" role="alert">
      {text}{' '}
      {fix && (
        <button type="button" className="word" onClick={fix.go}>
          {fix.label}
        </button>
      )}
    </div>
  );
}
