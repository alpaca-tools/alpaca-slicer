/**
 * Offers the commands to agents in the browser through WebMCP. Chrome's trial and the current draft of
 * the specification describe a tool differently, so one adapter speaks both.
 * https://github.com/webmachinelearning/webmcp
 */
import { type Command, commands, execute, findCommand, jsonSchema } from '../commands/registry.ts';

interface ModelContext {
  registerTool(tool: unknown, options?: { signal?: AbortSignal }): unknown;
}

const PREFIX = 'slicer_';

export const agentCommands = (): Command[] => commands().filter((c) => c.agent !== false);

/** Runs a command for an agent. Mistakes come back as text the agent can act on. */
export async function runForAgent(def: Command, input: unknown, signal?: AbortSignal) {
  try {
    const result = await execute(def, input, { byAgent: true, signal });
    return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

export function toolFor(def: Command) {
  const inputSchema = jsonSchema(def);
  const description = def.description;
  return {
    name: PREFIX + def.name,
    title: def.title,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: def.effect === 'none',
      untrustedContentHint: !!def.untrusted,
      consequentialHint: def.effect === 'consequential',
    },
    naturalLanguageProperties: {
      title: def.title,
      description,
      inputSchema,
      annotations: {
        effectHint: def.effect,
        outputTrustHint: def.untrusted ? 'untrusted' : 'trusted',
      },
    },
    execute: (input: unknown, context?: { signal?: AbortSignal }) =>
      runForAgent(def, input, context?.signal),
  };
}

/**
 * The same commands for agents that drive the page itself, through a console or a test:
 * `await alpaca.run('slice')`, `alpaca.commands()`.
 */
function offerInConsole() {
  (window as any).alpaca = {
    commands: () => agentCommands().map(({ name, description }) => ({ name, description })),
    describe: (name: string) => {
      const def = findCommand(name);
      return def && { ...toolFor(def), execute: undefined, naturalLanguageProperties: undefined };
    },
    run: async (name: string, input: unknown = {}) => {
      const def = findCommand(name.replace(PREFIX, ''));
      if (!def) throw new Error(`There is no command ${name}. alpaca.commands() lists them.`);
      return execute(def, input, { byAgent: true });
    },
  };
}

export function startAgent() {
  offerInConsole();
  const context: ModelContext | undefined =
    (document as any).modelContext ?? (navigator as any).modelContext;
  if (!context?.registerTool) return;
  const abort = new AbortController();
  for (const def of agentCommands()) {
    try {
      const registered = context.registerTool(toolFor(def), { signal: abort.signal });
      Promise.resolve(registered).catch((e) => console.warn(`WebMCP: ${def.name}`, e));
    } catch (e) {
      console.warn(`WebMCP: ${def.name}`, e);
    }
  }
}
