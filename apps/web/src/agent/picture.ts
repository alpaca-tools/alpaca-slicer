/** Agents outside of the browser don't see the page. This shows them the plate. */
import { z } from 'zod';
import { plateBy, plateNumber } from '../commands/print.ts';
import type { Command } from '../commands/registry.ts';
import { liveSettled } from '../engine/live.ts';
import { shownPreview } from '../engine/preview.ts';
import { app, itemsOn, set } from '../project/store.ts';
import { rulersInWords, type Side } from '../viewer/rulers.ts';
import { viewer, viewerProblem } from '../viewer/viewer.ts';

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

export const takePicture: Command = {
  name: 'take_picture',
  title: 'Take a picture',
  description: 'Shows the plate as a picture.',
  input: z
    .object({
      from: z.enum(['corner', 'top', 'front', 'back', 'left', 'right', 'user']).default('corner'),
      center_mm: z.tuple([z.number(), z.number(), z.number()]).optional(),
      size_mm: z.number().min(1).max(1000).default(40),
      plate: plateNumber,
    })
    .strict(),
  effect: 'none',
  async run({ plate: number, from, center_mm, size_mm }) {
    const input = { from, center_mm, size_mm };
    const { plate, selection } = app();
    const other = plateBy(number).plate.id;
    if (other === plate) return picture(input);
    set({ plate: other, selection: [] });
    try {
      return await picture(input);
    } finally {
      // Unless the user has moved on meanwhile.
      if (app().plate === other) set({ plate, selection });
    }
  },
};

interface Look {
  from: Side | 'user' | 'corner';
  center_mm?: [number, number, number];
  size_mm: number;
}

/** Of the plate that is shown. */
async function picture({ from, center_mm, size_mm }: Look) {
  await liveSettled();
  const view = viewer();
  if (!view)
    throw new Error(
      app().failure ?? viewerProblem() ?? 'The slicer is still loading. Try again in a moment.',
    );
  const place = center_mm && { center: center_mm, size: size_mm };
  const blob = await view.picture(from === 'corner' ? 'iso' : from, place);
  const { mode, layers, project, plate } = app();
  const z = mode === 'preview' ? shownPreview()?.z : null;
  const last = z ? Math.min(layers.to ?? z.length - 1, z.length - 1) : 0;
  const hides =
    from !== 'user' && itemsOn(project, plate).some((i) => i.parts.some((p) => p.type !== 'part'));
  return {
    image: await base64(blob),
    type: blob.type,
    shows: z
      ? `layers ${layers.from + 1} to ${last + 1} of ${z.length}, up to ${Number(z[last].toFixed(2))} mm. show_model goes back to the models.`
      : `the models${hides ? '. Holes and areas inside of them shine through' : ''}`,
    ...(from === 'corner' || from === 'user' ? {} : { rulers: rulersInWords(from) }),
  };
}
