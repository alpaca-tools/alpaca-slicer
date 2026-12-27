/**
 * The skills: how to do things well, in more words than fit into the descriptions of tools. Programs
 * that know skills load them by themselves. For the others there is a tool that reads the same files.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';

export interface Guides {
  skills: SkillsExtension;
  /** For agents: what there is to read, and when. */
  about: string;
  /** One of them, or a file that it points to. Without a name, what there is. */
  read(topic?: string, file?: string): Promise<string>;
}

export async function loadGuides(folder: string, strict = false): Promise<Guides> {
  const skills = await loadSkills(folder, {
    strict,
    cacheHint: { ttlMs: 60 * 60 * 1000, cacheScope: 'public' },
  });
  const guides = new Map(
    skills.entries.map(({ uri, frontmatter, resources }) => {
      const base = uri.slice(0, -'SKILL.md'.length);
      const files = Array.isArray(resources) ? resources.map((r) => r.uri.slice(base.length)) : [];
      return [String(frontmatter.name), { about: String(frontmatter.description), files }];
    }),
  );
  const names = [...guides.keys()];
  return {
    skills,
    about: `Returns a guide on how to do something well in the slicer: ${names.join(', ')}. Read the one that fits before you start on something bigger. Without a topic, it says what each is about. They are the skills of this server, so there is no need for it when you have those.`,
    async read(topic, file = 'SKILL.md') {
      if (!topic) return [...guides].map(([name, { about }]) => `${name}: ${about}`).join('\n\n');
      const guide = guides.get(topic);
      if (!guide) throw new Error(`There is no guide “${topic}”. There are: ${names.join(', ')}.`);
      if (!guide.files.includes(file))
        throw new Error(`${topic} has no file “${file}”. It has: ${guide.files.join(', ')}.`);
      const text = await readFile(join(folder, topic, file), 'utf8');
      return text.replace(/^---\n.*?\n---\n+/s, '');
    },
  };
}
