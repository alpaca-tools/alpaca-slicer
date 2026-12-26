/** A server's doors for tests, with a key that opens nothing else. */
import type { Doors } from '../src/agent-routes.ts';
import { Agents } from '../src/agents.ts';
import { doorsOf } from '../src/world.ts';

export const KEY = 'a-key-that-only-exists-in-tests-0123';

export const testDoors = (more: Partial<Doors> = {}): Doors => ({
  ...doorsOf(
    { key: KEY, onSite: () => false, setOnSite() {} },
    new Agents({ show() {} }),
    () => false,
  ),
  ...more,
});
