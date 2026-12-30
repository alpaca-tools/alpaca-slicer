/**
 * Offers the commands to agents in the browser through WebMCP.
 * https://webmachinelearning.github.io/webmcp/
 */
import { type Command, execute } from '../commands/registry.ts';
import { agentCommand, agentCommands, describe } from './describe.ts';

interface ModelContext {
  registerTool(tool: unknown): Promise<void>;
  waitForToolsUntil?(offered: Promise<unknown>): void;
}

const PREFIX = 'slicer_';

const asTool = (def: Command) => ({
  ...describe(def),
  name: PREFIX + def.name,
  annotations: {
    readOnlyHint: def.effect === 'none',
    untrustedContentHint: !!def.untrusted,
    consequentialHint: def.effect === 'consequential',
  },
});

/** The browser keeps the reason of a failure to itself, so a mistake is an answer to act on. */
async function runForAgent(def: Command, input: unknown, signal?: AbortSignal) {
  try {
    return (await execute(def, input, { byAgent: true, signal })) ?? { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The same commands for agents that drive the page itself, through a console or a test:
 * `await alpaca.run('slice')`, `alpaca.commands()`.
 */
function offerInConsole() {
  (window as any).alpaca = {
    commands: () => agentCommands().map(({ name, description }) => ({ name, description })),
    describe: (name: string) => {
      const def = agentCommand(name.replace(PREFIX, ''));
      return def && asTool(def);
    },
    run: async (name: string, input: unknown = {}, { signal }: { signal?: AbortSignal } = {}) => {
      const def = agentCommand(name.replace(PREFIX, ''));
      if (!def) throw new Error(`There is no command ${name}. alpaca.commands() lists them.`);
      return execute(def, input, { byAgent: true, signal });
    },
  };
}

/** Offers everything once the app is ready. An agent that looks earlier is asked to wait. */
export function startAgent(ready: Promise<void>) {
  const context: ModelContext | undefined =
    (document as any).modelContext ?? (navigator as any).modelContext;
  const offered = ready.then(async () => {
    offerInConsole();
    if (!context) return;
    await Promise.all(
      agentCommands().map((def) =>
        context.registerTool({
          ...asTool(def),
          execute: (input: unknown, options?: { signal?: AbortSignal }) =>
            runForAgent(def, input, options?.signal),
        }),
      ),
    );
  });
  offered.catch((e) => console.warn('WebMCP', e));
  try {
    context?.waitForToolsUntil?.(offered);
  } catch (e) {
    console.warn('WebMCP', e);
  }
}
