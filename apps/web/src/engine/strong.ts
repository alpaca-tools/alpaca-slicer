import { canUseThreads } from './client.ts';

/**
 * Whether this computer has enough for a model that keeps all its cores busy for half a minute and takes well over
 * a gigabyte of memory. Phones and tablets have many cores too, but give a page far less memory: they are told by
 * the finger. Only Chrome and its relatives say how much memory there is, in GB; elsewhere the cores have to do.
 */
export function isStrong(): boolean {
  const { hardwareConcurrency: cores, deviceMemory: memory = 8 } = navigator as Navigator & {
    deviceMemory?: number;
  };
  return canUseThreads() && cores >= 8 && memory >= 8 && !matchMedia('(pointer: coarse)').matches;
}
