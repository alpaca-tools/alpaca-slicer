/** “Add MCP”: how Claude and other agents get into the slicer, and who of them is there. */
import { RENEW, SITE, VERSION } from '@alpaca/local/site';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { connectAgents, disconnectAgents, workHere } from '../agent/bridge.ts';
import { act, command } from '../commands/registry.ts';
import { isLocal } from '../local/client.ts';
import { useApp } from '../project/store.ts';
import { Options, Pop, Switch, touch } from './bits.tsx';

command({
  name: 'add_mcp',
  title: 'Let Claude and other agents work here',
  description: 'Opens the menu that adds the slicer to Claude and other programs.',
  input: z.object({}),
  effect: 'none',
  agent: false,
  menu: { label: 'Add MCP', when: () => !touch.matches },
  run: () => document.querySelector<HTMLElement>('.mcp')?.click(),
});

/** Safari lets no website reach apps on the computer. There, agents only work in a page of their own. */
const closed =
  location.protocol === 'https:' &&
  /^(?!.*(chrom|crios|android)).*safari/i.test(navigator.userAgent);

const NAME = 'alpaca-slicer';
const json = JSON.stringify;

/**
 * How programs start the one that brings them here, or that has a slicer of its own in the background.
 * npx asks the website each time. Without a network it would try again for more than a minute before it
 * takes the copy that it has.
 */
const startOf = (unseen: boolean) => ({
  command: 'npx',
  args: ['-y', '--fetch-retries=0', `${SITE}/${NAME}.tgz`, ...(unseen ? ['--headless'] : [])],
});
const lineOf = (unseen: boolean) => {
  const { command, args } = startOf(unseen);
  return [command, ...args].join(' ');
};

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    setTimeout(() => setDone(false), 2000);
  };
  return (
    <button type="button" className="soft" onClick={() => act(copy())}>
      {done ? 'Copied' : label}
    </button>
  );
}

interface Program {
  id: string;
  label: string;
  /** In a sentence. */
  name: string;
  how(unseen: boolean): ReactNode;
  /** From when on this page can find it. */
  found: string;
}

const PROGRAMS: Program[] = [
  {
    id: 'claude',
    label: 'Claude',
    name: 'Claude',
    how: (unseen) => (
      <>
        <a className="soft" href={`${SITE}/${NAME}.mcpb`} download>
          Download the extension
        </a>
        <p className="hint">
          Open it with the Claude app and choose Install
          {unseen ? ', then switch on “Work without a window”.' : '.'}
        </p>
      </>
    ),
    found: 'It’s there as soon as the extension is installed and Claude is open.',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    name: 'Claude Code',
    how: (unseen) => (
      <>
        <code>
          claude mcp add -s user {NAME} -- {lineOf(unseen)}
        </code>
        <Copy text={`claude mcp add -s user ${NAME} -- ${lineOf(unseen)}`} />
        <p className="hint">Run it in a terminal. It needs Node.js.</p>
      </>
    ),
    found: 'It’s there as soon as you start a new session.',
  },
  {
    id: 'cursor',
    label: 'Grok Build',
    name: 'Grok Build',
    how: (unseen) => (
      <>
        <a
          className="soft"
          href={`cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(btoa(json(startOf(unseen))))}`}
        >
          Add to Grok Build (was Cursor)
        </a>
        <p className="hint">It needs Node.js.</p>
      </>
    ),
    found: 'It’s there as soon as you have added the slicer.',
  },
  {
    id: 'vscode',
    label: 'VS Code',
    name: 'VS Code',
    how: (unseen) => (
      <>
        <a
          className="soft"
          href={`vscode:mcp/install?${encodeURIComponent(json({ name: NAME, ...startOf(unseen) }))}`}
        >
          Add to VS Code
        </a>
        <p className="hint">It needs Node.js.</p>
      </>
    ),
    found: 'It’s there as soon as you have added the slicer and started its server.',
  },
  {
    id: 'other',
    label: 'Others',
    name: 'your agent',
    how: (unseen) => (
      <>
        <code>{lineOf(unseen)}</code>
        <div className="grid2">
          <Copy text={lineOf(unseen)} />
          <Copy
            text={json({ mcpServers: { [NAME]: startOf(unseen) } }, null, 2)}
            label="Copy as JSON"
          />
        </div>
        <p className="hint">Add it as a local server (stdio). It needs Node.js.</p>
      </>
    ),
    found: 'It’s there as soon as it has started the server.',
  },
];

/** The one that was looked at last, for when the menu opens again. */
let last = PROGRAMS[0].id;

function Connect({ name, found }: Program) {
  const { wanted, refused } = useApp((s) => s.agents);
  if (!wanted)
    return (
      <>
        <button type="button" className="soft" onClick={connectAgents}>
          Connect this tab
        </button>
        <p className="hint">Your browser asks once if this page may reach apps on this device.</p>
      </>
    );
  return (
    <div role="status">
      <p>{refused ? 'Your browser doesn’t let this page in.' : `Looking for ${name}…`}</p>
      <p className="hint">
        {refused
          ? 'Allow it to reach apps on this device: in the site settings, left of the address.'
          : found}
      </p>
    </div>
  );
}

/** What to do in the program, and then here. */
function Programs({ another }: { another?: boolean }) {
  const [id, setId] = useState(last);
  const [unseen, setUnseen] = useState(false);
  const program = PROGRAMS.find((p) => p.id === id)!;
  const { name, how } = program;
  const alone = another || isLocal || closed || unseen;
  return (
    <>
      {!another && <h2>Let {name} slice for you</h2>}
      <Options
        row
        label="Program"
        options={PROGRAMS}
        value={id}
        onChange={(next) => {
          last = next;
          setId(next);
        }}
      />
      <ol className={alone ? 'steps one' : 'steps'}>
        <li>{how(unseen)}</li>
        {!alone && (
          <li>
            <Connect {...program} />
          </li>
        )}
      </ol>
      <Switch label="Without a window" on={unseen} onChange={setUnseen} />
      {unseen && (
        <p className="hint">
          It works in the background, and shows you the plate in the conversation where the program
          can do that. This needs Chrome, Edge, Brave or Chromium on your computer.
        </p>
      )}
      {!another && (
        <>
          <p>Then ask it: “Open the newest model in my downloads and slice it.”</p>
          <p className="hint">
            What it looks at goes to {name}: names, sizes and pictures of your models.
          </p>
        </>
      )}
    </>
  );
}

/** The program on the computer stays as it was added, until its user does this. */
function Renew({ version }: { version: string }) {
  return (
    <div className="renew" role="status">
      <p>
        The program on your computer is version {version}. Version {VERSION} is out, with fixes that
        may matter for security.
      </p>
      <p className="hint">
        In the Claude app: <a href={`${SITE}/${NAME}.mcpb`}>download the extension</a> again and
        install it. Everywhere else, run this in a terminal:
      </p>
      <code>{RENEW}</code>
      <Copy text={RENEW} />
      <p className="hint">Then restart the program that your agent runs in.</p>
    </div>
  );
}

function Connected() {
  const { who, here, behind } = useApp((s) => s.agents);
  const many = who.length > 1;
  return (
    <>
      <h2>
        {who.join(' and ')} {many ? 'are' : 'is'} connected
      </h2>
      <p>
        {many ? 'They work' : 'It works'} in{' '}
        {here ? 'this tab. You see every step and can undo it.' : 'another tab.'}
      </p>
      {behind && <Renew version={behind} />}
      {!here && (
        <button type="button" className="soft" onClick={() => act(workHere())}>
          Work in this tab
        </button>
      )}
      <details>
        <summary>Add another program</summary>
        <Programs another />
      </details>
      <button type="button" className="quiet" onClick={disconnectAgents}>
        Disconnect
      </button>
    </>
  );
}

export function AddMcp() {
  const { who, here, doing } = useApp((s) => s.agents);
  const [first, ...others] = who;
  return (
    <Pop
      className="plain mcp"
      side="bottom"
      wide
      title={first ? 'Agents in the slicer' : 'Let Claude and other agents work here'}
      label={
        first ? (
          <>
            <i className={`agent${here ? ' at-work' : ''}${doing ? ' busy' : ''}`} />
            {first}
            {others.length > 0 && ` +${others.length}`}
          </>
        ) : (
          'Add MCP'
        )
      }
    >
      {() => (first ? <Connected /> : <Programs />)}
    </Pop>
  );
}
