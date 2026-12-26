import { posix, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fullPath } from '../src/files.ts';

describe('a path that an agent gives', () => {
  it('may start at the home folder', () => {
    const full = (path: string) => fullPath(path, posix, '/home/me');
    expect(full('~/Downloads/a.stl')).toBe('/home/me/Downloads/a.stl');
    expect(full('~')).toBe('/home/me');
    expect(full('/a/../b/c.stl')).toBe('/b/c.stl');
    // Some names have a meaning when text gets replaced.
    expect(fullPath('~/a.stl', posix, '/home/$&$1')).toBe('/home/$&$1/a.stl');
    for (const wrong of ['a.stl', './a.stl', '~you/a.stl', '', undefined, 7])
      expect(() => fullPath(wrong, posix, '/home/me'), String(wrong)).toThrow('not an absolute');
  });

  it('never leads into a network, where Windows would hand out who its user is', () => {
    const full = (path: string, home = 'C:\\Users\\me') => fullPath(path, win32, home);
    expect(full('~\\a.stl')).toBe('C:\\Users\\me\\a.stl');
    expect(full('D:/models/a.stl')).toBe('D:\\models\\a.stl');
    for (const path of [
      '\\\\evil.example\\share\\a.stl',
      '//evil.example/share/a.stl',
      '\\/evil.example/share/a.stl',
      '\\\\?\\UNC\\evil.example\\share\\a.stl',
      '\\\\.\\pipe\\a.stl',
    ])
      expect(() => full(path), path).toThrow('none in a network');
    // Unless that is where their home is.
    const home = '\\\\server\\people\\me';
    expect(full('~/a.stl', home)).toBe(`${home}\\a.stl`);
    expect(full(home, home)).toBe(home);
    expect(() => full(`${home}2\\a.stl`, home)).toThrow('none in a network');
  });
});
