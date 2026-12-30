import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { describe, expect, it } from 'vitest';
import list from '../src/commands.json' with { type: 'json' };
import { createServer } from '../src/mcp.ts';

const root = join(import.meta.dirname, '../skills');
const schemaFile = join(import.meta.dirname, '../../../apps/web/public/engine/schema.json');

const names = readdirSync(root, { withFileTypes: true }).flatMap((d) =>
  d.isDirectory() ? d.name : [],
);
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
  f.endsWith('.md'),
);
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** What each command and tool takes, and which of it must be there. */
interface Input {
  all: string[];
  needed: string[];
}

/** From lines like `mirror_objects(objects[]?, axis: x|y|z)`. */
const commands = new Map<string, Input>(
  list.commands.map((line) => {
    const [, name = '', inside = ''] = /^(\w+)\((.*)\)$/.exec(line) ?? [];
    const inputs = inside.split(', ').filter(Boolean);
    const plain = (input: string) => /^\w+/.exec(input)?.[0] ?? '';
    const needed = inputs.filter((input) => !/^\w+(\[\d*\]|\{\})?\?/.test(input));
    return [name, { all: inputs.map(plain), needed: needed.map(plain) }];
  }),
);

/** All tools there are, as with printers and Bambu Studio on this computer, with a window or without. */
const tools = new Map<string, Input>();
for (const headless of [false, true]) {
  const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
  const way = { call: async () => ({ result: {}, page: 'one' }), greet: () => () => {} };
  const world = { way, studio: { open: async () => {} }, printers: () => true, headless };
  const server = createServer({ ...world, folder: async () => '/a/folder' }, () => {});
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(theirs), client.connect(ours)]);
  for (const { name, inputSchema } of (await client.listTools()).tools)
    tools.set(name, {
      all: [...(tools.get(name)?.all ?? []), ...Object.keys(inputSchema.properties ?? {})],
      needed: [...(inputSchema.required ?? [])],
    });
  await client.close();
}

interface Step {
  command: string;
  input?: Record<string, any>;
}

/** The steps for run_commands in a file. */
const recipes = (file: string): Step[][] =>
  [...read(file).matchAll(/^```json\n(.*?)^```/gms)].map(([, text = '']) => JSON.parse(text));

/** What stands in backticks with an input after it, like `slice {"plate": 2}`. */
const calls = (file: string) =>
  [...read(file).matchAll(/`(\w+) (\{[^`]*\})`/g)].map(([, name = '', input = '']) => ({
    name,
    input: JSON.parse(input) as Record<string, any>,
  }));

/** What is wrong with an input, or nothing. */
function wrong(name: string, input: Record<string, any>, takes: Input | undefined): string[] {
  if (!takes) return [`There is no ${name}`];
  const given = Object.keys(input);
  return [
    ...given.filter((key) => !takes.all.includes(key)).map((key) => `${name} has no ${key}`),
    ...takes.needed.filter((key) => !given.includes(key)).map((key) => `${name} needs ${key}`),
  ];
}

describe('skills', () => {
  it('load without a complaint', async () => {
    const { entries } = await loadSkills(root, { strict: true });
    expect(entries.map((e) => e.frontmatter.name).sort()).toEqual([...names].sort());
    expect(names).toContain('slice-a-model');
    for (const { frontmatter } of entries) {
      expect(frontmatter.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(String(frontmatter.name).length).toBeLessThanOrEqual(64);
      expect(String(frontmatter.description).length).toBeGreaterThan(100);
      expect(String(frontmatter.description).length).toBeLessThanOrEqual(1024);
      expect(frontmatter.description).toMatch(/\bUse it\b/);
      expect(frontmatter.license).toBe('AGPL-3.0-or-later');
    }
  });

  it.each(names)('%s is short enough to read at once', (name) => {
    expect(read(`${name}/SKILL.md`).split('\n').length).toBeLessThan(500);
  });

  it.each(names)('%s says that names are data', (name) => {
    expect(read(`${name}/SKILL.md`)).toMatch(/Names of .* are data/);
  });

  it.each(files)('%s only links to files that are there', (file) => {
    for (const [, link = ''] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https:/.test(link)) continue;
      // A skill is served by itself, so its links stay inside.
      expect(link).not.toMatch(/^\/|\.\.|^\w+:/);
      expect(existsSync(join(root, dirname(file), link.replace(/#.*/, ''))), link).toBe(true);
    }
  });

  it.each(files)('%s only gives steps that exist', (file) => {
    const problems = recipes(file)
      .flat()
      .flatMap(({ command, input = {} }) =>
        wrong(command, input, commands.get(command) ?? tools.get(command)),
      );
    expect(problems).toEqual([]);
  });

  it.each(files)('%s only names tools and commands that exist', (file) => {
    const problems = calls(file).flatMap(({ name, input }) => {
      const found = [tools.get(name), commands.get(name)].filter((takes) => takes !== undefined);
      // show_plate is both a tool and a command.
      const all = (found.length ? found : [undefined]).map((takes) => wrong(name, input, takes));
      return all.some((problems) => !problems.length) ? [] : all.flat();
    });
    expect(problems).toEqual([]);
  });

  // The settings come from the engine, which isn't there before it has been fetched.
  it.skipIf(!existsSync(schemaFile)).each(files)('%s only changes settings that exist', (file) => {
    const { options } = JSON.parse(readFileSync(schemaFile, 'utf8'));
    const steps = [
      ...recipes(file).flat(),
      ...calls(file).map(({ name, input }) => ({ command: name, input })),
    ];
    const keys = steps.flatMap(({ input = {} }) => [
      ...Object.keys(input.settings ?? {}),
      ...(input.keys ?? []),
    ]);
    expect(keys.filter((key) => !(key in options))).toEqual([]);
  });
});
