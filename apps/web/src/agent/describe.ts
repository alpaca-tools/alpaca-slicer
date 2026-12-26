/** The commands in the way agents get to see them. */
import { z } from 'zod';
import { type Command, commands, findCommand, jsonSchema } from '../commands/registry.ts';

export const agentCommands = (): Command[] => commands().filter((c) => c.agent !== false);

export const agentCommand = (name: string): Command | undefined => {
  const def = findCommand(name);
  return def?.agent === false ? undefined : def;
};

/** These are tools of their own for agents outside of the browser. */
const TOOLS = new Set(['open_model', 'get_project']);

/** What run_commands takes there: all that stays in the slicer. */
export const inside = (def: Command): boolean =>
  def.agent !== false && def.effect !== 'consequential' && !TOOLS.has(def.name);

export const describe = (def: Command) => ({
  name: def.name,
  title: def.title,
  description: def.description,
  inputSchema: jsonSchema(def),
});

interface Property {
  type?: string;
  enum?: string[];
  pattern?: string;
  prefixItems?: unknown[];
}

/** A command in a line, like `mirror_objects(objects[]?, axis: x|y|z)`. */
export function signature(def: Command): string {
  const { properties = {}, required = [] } = jsonSchema(def) as {
    properties?: Record<string, Property>;
    required?: string[];
  };
  const input = Object.entries(properties).map(([name, property]) => {
    const { type, enum: choice, pattern, prefixItems } = property;
    const many = prefixItems ? `[${prefixItems.length}]` : '[]';
    const kind = type === 'array' ? many : type === 'object' ? '{}' : '';
    const values = choice?.join('|') ?? (pattern?.startsWith('^#') ? '#RRGGBB' : '');
    const needed = required.includes(name) ? '' : '?';
    return `${name}${kind}${needed}${values && values.length < 60 ? `: ${values}` : ''}`;
  });
  return `${def.name}(${input.join(', ')})`;
}

/** For agents outside of the browser, which don't get a list of tools from the page. */
export const describeCommands: Command = {
  name: 'describe_commands',
  title: 'Explain commands',
  description: 'Explains commands and their input.',
  input: z.object({ commands: z.array(z.string()).max(60).optional() }).strict(),
  effect: 'none',
  run({ commands: names }: { commands?: string[] }) {
    if (!names?.length)
      return {
        commands: commands()
          .filter(inside)
          .map((c) => ({ command: signature(c), title: c.title })),
      };
    return {
      commands: names.map((name) => {
        const def = agentCommand(name.replace(/\(.*/, '').trim());
        if (def && inside(def)) return describe(def);
        const error = def ? 'This is a tool of its own.' : 'There is no such command.';
        return { name, error };
      }),
    };
  },
};
