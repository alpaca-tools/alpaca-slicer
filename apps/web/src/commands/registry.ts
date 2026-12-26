/**
 * Everything the app can do is a command. The interface, the ⌘K palette and agents (WebMCP) all run the
 * same ones, so an agent can do whatever a person can, with the same checks and the same undo.
 */
import { z } from 'zod';
import { isLocal } from '../local/client.ts';
import { notify } from '../project/store.ts';

export interface Context {
  signal?: AbortSignal;
  byAgent: boolean;
  /** Where a file goes that a command makes, if not to the browser's downloads. Returns its path. */
  save?(name: string, bytes: Uint8Array): Promise<string>;
}

export interface Command<S extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  title: string;
  /** For agents: what it does, when to use it, what comes back. */
  description: string;
  input: S;
  /** `consequential` leaves this browser: it writes a file, or reaches a printer. */
  effect: 'none' | 'modifies' | 'consequential';
  /** The answer contains text from opened files. */
  untrusted?: boolean;
  /** False for what only makes sense with a mouse, like opening a file dialog. */
  agent?: boolean;
  /** Needs the server that `npm start` runs, so the website doesn't have it. */
  local?: boolean;
  /** Shown in ⌘K when it needs no input. */
  menu?: { label: string; keys?: string; when?: () => boolean };
  run(input: z.output<S>, context: Context): O | Promise<O>;
}

export interface Runner<S extends z.ZodType, O> {
  (input: z.input<S>, context?: Partial<Context>): Promise<O>;
  command: Command<S, O>;
}

// Otherwise zod builds functions from text, which the page's security policy forbids.
z.config({ jitless: true });

const registry = new Map<string, Command<any, any>>();

export function command<S extends z.ZodType, O>(def: Command<S, O>): Runner<S, O> {
  // A misspelled name should be an error, not silently ignored.
  if (def.input instanceof z.ZodObject) def = { ...def, input: def.input.strict() as unknown as S };
  if (!def.local || isLocal) registry.set(def.name, def);
  const runner = ((input: z.input<S>, context: Partial<Context> = {}) =>
    execute(def, input, context)) as Runner<S, O>;
  runner.command = def;
  return runner;
}

/** Starts at once, not in a later turn, so that dragging stays smooth. */
export async function execute<O>(
  def: Command<any, O>,
  input: unknown,
  context: Partial<Context> = {},
): Promise<O> {
  const parsed = def.input.safeParse(input ?? {});
  if (!parsed.success) throw new Error(explain(def, parsed.error));
  return def.run(parsed.data, { byAgent: false, ...context });
}

function explain(def: Command, error: z.ZodError): string {
  const issues = error.issues.map((i) => {
    const where = i.path.join('.');
    return where ? `${where}: ${i.message}` : i.message;
  });
  return `${def.title}: ${issues.join('; ')}`;
}

export const commands = (): Command[] => [...registry.values()];
export const findCommand = (name: string): Command | undefined => registry.get(name);

/** For the interface: runs something and shows a failure instead of throwing it. */
export function act(work: Promise<unknown> | (() => Promise<unknown>)): void {
  const p = typeof work === 'function' ? work() : work;
  p.catch((e: unknown) => {
    const text = e instanceof Error ? e.message : String(e);
    if (text !== 'Cancelled') notify(text, { error: true });
  });
}

export const jsonSchema = (def: Command): Record<string, unknown> => {
  const { $schema, ...schema } = z.toJSONSchema(def.input, { io: 'input' }) as Record<
    string,
    unknown
  >;
  return schema;
};
