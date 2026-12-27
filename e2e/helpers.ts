import { test as base, type Page } from '@playwright/test';

type Triangle = [number, number, number][];

function box(x: number, y: number, z: number, w: number, d: number, h: number): Triangle[] {
  const v = [0, 1, 2, 3, 4, 5, 6, 7].map((i): [number, number, number] => [
    x + ((i + 1) & 2 ? w : 0),
    y + (i & 2 ? d : 0),
    z + (i & 4 ? h : 0),
  ]);
  const faces = [
    '021',
    '032',
    '456',
    '467',
    '015',
    '054',
    '126',
    '165',
    '237',
    '276',
    '304',
    '347',
  ];
  return faces.map((f) => [...f].map((c) => v[Number(c)]));
}

const stl = (triangles: Triangle[]) =>
  Buffer.from(
    `solid test\n${triangles
      .map(
        (t) =>
          `facet normal 0 0 0\nouter loop\n${t.map((p) => `vertex ${p.join(' ')}\n`).join('')}endloop\nendfacet\n`,
      )
      .join('')}endsolid test\n`,
  );

/** A plate on a thin leg, so it needs supports. */
export const table = () => ({
  name: 'table.stl',
  mimeType: 'model/stl',
  buffer: stl([...box(-5, -5, 0, 10, 10, 10.01), ...box(-20, -10, 10, 40, 20, 4)]),
});
export const cube = () => ({
  name: 'cube.stl',
  mimeType: 'model/stl',
  buffer: stl(box(0, 0, 0, 20, 20, 20)),
});

/** A square plate with a bore of 10 mm in its middle. */
export const plate = () => {
  const ring = (z: number, far: (angle: number) => number) =>
    Array.from({ length: 48 }, (_, i): [number, number, number] => {
      const angle = (i / 48) * 2 * Math.PI;
      return [Math.cos(angle) * far(angle), Math.sin(angle) * far(angle), z];
    });
  const edge = (a: number) => 20 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
  const rings = [ring(0, edge), ring(8, edge), ring(8, () => 5), ring(0, () => 5)];
  const triangles = rings.flatMap((from, k) => {
    const to = rings[(k + 1) % rings.length];
    return from.flatMap((p, i): Triangle[] => {
      const next = (i + 1) % from.length;
      return [
        [p, from[next], to[next]],
        [p, to[next], to[i]],
      ];
    });
  });
  return { name: 'plate.stl', mimeType: 'model/stl', buffer: stl(triangles) };
};

/** A cube with a flat pointed roof, so that thin layers are of use. */
export const house = () => ({
  name: 'house.stl',
  mimeType: 'model/stl',
  buffer: stl([
    ...box(0, 0, 0, 20, 20, 12).filter((_, i) => i !== 2 && i !== 3),
    ...[
      [0, 0, 20, 0],
      [20, 0, 20, 20],
      [20, 20, 0, 20],
      [0, 20, 0, 0],
    ].map(
      ([a, b, c, d]): Triangle => [
        [a, b, 12],
        [c, d, 12],
        [10, 10, 14],
      ],
    ),
  ]),
});

export async function start(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open file' }).waitFor();
  await page.waitForFunction(() => (window as any).alpaca);
}

export async function open(page: Page, file: ReturnType<typeof cube>, button = 'Open file') {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await chooser).setFiles(file);
  await page.getByText('Print on').waitFor();
}

/** The exact result. Until it is there, the sentence says "about". */
export const sliced = (page: Page) =>
  page.getByText(/^Takes (?!about)/).waitFor({ timeout: 60_000 });

export const run = (page: Page, name: string, input: unknown = {}): Promise<any> =>
  page.evaluate(([n, i]) => (window as any).alpaca.run(n, i), [name, input] as const);

/** Until the view has flown to what was opened. */
export async function still(page: Page) {
  let before = '';
  for (let i = 0; i < 60; i++) {
    const now = (await page.locator('canvas').first().screenshot()).toString('base64');
    if (now === before) return;
    before = now;
    await page.waitForTimeout(100);
  }
}

/** The share of pixels that are clearly different in two pictures. */
export const difference = (page: Page, ...pictures: [Buffer, Buffer]): Promise<number> =>
  page.evaluate(
    async (files) => {
      const [a, b] = await Promise.all(
        files.map(async (file) => {
          const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
          const { width, height } = await createImageBitmap(new Blob([bytes]));
          const context = new OffscreenCanvas(width, height).getContext('2d')!;
          context.drawImage(await createImageBitmap(new Blob([bytes])), 0, 0);
          return context.getImageData(0, 0, width, height).data;
        }),
      );
      let count = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) > 40) count++;
      return count / (a.length / 4);
    },
    pictures.map((p) => p.toString('base64')),
  );

/** Fails a test when the page logs an error. */
export const test = base.extend<{ quiet: undefined }>({
  quiet: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await use(undefined);
      if (errors.length) throw new Error(`The page logged errors:\n${errors.join('\n')}`);
    },
    { auto: true },
  ],
});
