/** What agents get to see of the commands, and that the program they start knows the same ones. */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../src/commands/cut.ts';
import '../src/commands/objects.ts';
import '../src/commands/parts.ts';
import '../src/commands/print.ts';
import '../src/commands/settings.ts';
import '../src/commands/strengthen.ts';
import {
  agentCommands,
  describeCommands,
  describe as explain,
  inside,
  signature,
} from '../src/agent/describe.ts';

describe('commands for agents', () => {
  it('are in the list that run_commands shows', async () => {
    const lines = agentCommands().filter(inside).map(signature);
    const text = `${JSON.stringify({ commands: lines }, null, 2)}\n`;
    const file = '../../../packages/local/src/commands.json';
    // After a change to the commands: npx vitest run apps/web/test/agents.test.ts -u
    await expect(text).toMatchFileSnapshot(join(import.meta.dirname, file));
  });

  it('can each be read in a line', () => {
    const lines = Object.fromEntries(agentCommands().map((c) => [c.name, signature(c)]));
    expect(lines.undo).toBe('undo()');
    expect(lines.strengthen).toBe(
      'strengthen(object?, existing_spot?, center_mm[3]?, size_mm?, infill_percent?)',
    );
    expect(lines.set_filament).toBe('set_filament(number?, preset?, color?: #RRGGBB)');
    expect(lines.mirror_objects).toBe('mirror_objects(objects[]?, axis: x|y|z)');
    expect(lines.change_settings).toMatch(/^change_settings\(settings\{\}, /);
  });

  it('explain themselves, a few or all', () => {
    const tell = (input: object) => describeCommands.run(input, { byAgent: true }) as any;
    const all = tell({}).commands.map((c: { command: string }) => c.command);
    expect(all).toContain('undo()');
    expect(all.join()).not.toMatch(/export_file|open_model/);
    const names = ['strengthen(object?)', 'nonsense', 'export_file'];
    const { commands } = tell({ commands: names });
    expect(commands[0]).toEqual(explain(agentCommands().find((c) => c.name === 'strengthen')!));
    expect(commands[1]).toEqual({ name: 'nonsense', error: 'There is no such command.' });
    expect(commands[2]).toEqual({ name: 'export_file', error: 'This is a tool of its own.' });
  });
});
