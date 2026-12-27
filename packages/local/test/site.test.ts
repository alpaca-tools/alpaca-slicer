import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { isBehind, RENEW, SITE, VERSION } from '../src/site.ts';

it('knows which programs are older than the page', () => {
  for (const old of ['1.0.0', '1.1.0', '0.9.12']) expect(isBehind(old, '1.1.1'), old).toBe(true);
  for (const fine of ['1.1.1', '1.1.2', '1.10.0', '2.0.0'])
    expect(isBehind(fine, '1.1.1'), fine).toBe(false);
  expect(isBehind('1.9.0', '1.10.0')).toBe(true);
  expect(isBehind(VERSION)).toBe(false);
  // It goes to agents, so nothing but a version does.
  for (const strange of [undefined, 1, '', '1.0', '1.0.0 and more', '1.0.0\n'])
    expect(isBehind(strange, '1.1.1'), String(strange)).toBe(false);
});

it('names the copy that npx keeps of the address', () => {
  const name = createHash('sha512').update(`${SITE}/alpaca-slicer.tgz`).digest('hex').slice(0, 16);
  expect(RENEW.split(' ').at(-1)).toBe(name);
});
