/**
 * The plate in the chat. The program that brings agents to the slicer hands this page to the chat, which
 * shows it in a frame that can't reach anything. All it knows comes from tools that the chat calls for it.
 */
import { SITE, VERSION } from '@alpaca/local/site';
import letters from '@fontsource-variable/recursive/files/recursive-latin-casl-normal.woff2';
import {
  App,
  applyDocumentTheme,
  type McpUiHostContext,
  type McpUiToolResultNotification,
} from '@modelcontextprotocol/ext-apps';
import { FORMAT, type PlateView } from './pack.ts';
import { Stage } from './stage.ts';
import { type Entry, legendOf, numbersOf, warningsOf } from './words.ts';

/** Nobody waits longer than that for a piece of the plate. */
const PIECE_MS = 60_000;
/** The program answers after less than two minutes, also when slicing goes on. */
const WORK_MS = 180_000;
/** After that something is odd, and whoever looks at it should know. */
const ODD_MS = 20_000;
/** So many pieces are on their way at once. */
const AT_ONCE = 4;

/** What `show_plate` says of a plate that it has ready. */
interface Ready {
  view: string;
  parts: number;
  buttons: string[];
}
type Result = McpUiToolResultNotification['params'];

const find = <T extends Element = HTMLElement>(what: string) => document.querySelector<T>(what)!;
const picture = find<HTMLImageElement>('.stage img');
const full = find<HTMLButtonElement>('#full');
const told = find('#tell');
const slider = find<HTMLInputElement>('#layers input[type="range"]');
const note = find('.note');
const actions = find('.actions');

const app = new App(
  { name: 'alpaca-slicer-plate', title: 'Alpaca Slicer', version: VERSION },
  { availableDisplayModes: ['inline', 'fullscreen'] },
  { autoResize: true, webMcpBridge: false },
);

// ---- the tools ----

/** The program has said no, in words. */
class Refused extends Error {}

const textOf = ({ content }: Result) => content?.find((c) => c.type === 'text')?.text ?? '';

/** Why something failed. When a command did, that is among what `run_commands` says. */
function reasonIn(answer: Result): string {
  const text = textOf(answer);
  try {
    return JSON.parse(text).failed?.error ?? text;
  } catch {
    return text || 'That didn’t work.';
  }
}

/** Throws what a tool says when it fails. */
async function ask(name: string, input: Record<string, unknown>, timeout = WORK_MS) {
  const answer = await app
    .callServerTool({ name, arguments: input }, { timeout })
    .catch((e: unknown) => {
      console.warn(e);
      throw new Error('The slicer didn’t answer.');
    });
  if (answer.isError) throw new Refused(reasonIn(answer));
  return answer;
}

async function askFor<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const text = textOf(await ask(name, input));
  try {
    return JSON.parse(text);
  } catch {
    // When something takes very long, it says so in words.
    throw new Error(text);
  }
}

/** All pieces of a plate, a few at a time, since a chat doesn't let a large one through. */
async function fetchPlate({ view, parts }: Ready): Promise<PlateView> {
  const pieces = new Array<string>(parts);
  let next = 0;
  const work = async () => {
    while (next < parts) {
      const part = next++;
      try {
        pieces[part] = textOf(await ask('plate_data', { view, part }, PIECE_MS));
      } catch (e) {
        next = parts;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts) }, work));
  return JSON.parse(pieces.join(''));
}

// ---- the plate ----

const LOADING = 'Loading the plate…';
const AS_IT_IS = 'Show the plate as it is now';

let stage: Stage | null = null;
let plate: PlateView | null = null;
let ready: Ready | null = null;
/** What the agent asked for. */
let wanted: { plate?: number } = {};
/** Kinds of lines by their names, and filaments by their numbers. */
const hidden = new Set<string | number>(['Seam']);

const mode = () => find<HTMLInputElement>('#view :checked').value;
const several = () => (stage?.kinds.tools.size ?? 0) > 1;
/** The filaments when there are several, as in the app. */
const colorBy = () =>
  several() && find<HTMLInputElement>('#by input').checked ? 'filament' : 'feature';

/** Says something in the middle, and offers what can be done about it. Without words, that goes away. */
function tell(text = '', label = '', go?: () => void) {
  const button = find<HTMLButtonElement>('#tell button');
  told.hidden = !text;
  find('#tell p').textContent = text;
  button.hidden = !go;
  button.textContent = label;
  button.onclick = go ?? null;
}

function paint() {
  stage?.setColors(colorBy(), hidden);
}

function entry({ key, name, color }: Entry): HTMLLIElement {
  const item = document.createElement('li');
  const button = document.createElement('button');
  const bar = document.createElement('i');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(!hidden.has(key)));
  bar.style.background = color;
  if (key === 'Seam') {
    bar.className = 'dot';
    button.title = 'Where outer walls start and end';
  }
  button.append(bar, name);
  button.onclick = () => {
    if (!hidden.delete(key)) hidden.add(key);
    button.setAttribute('aria-pressed', String(!hidden.has(key)));
    paint();
  };
  item.append(button);
  return item;
}

function showLegend() {
  find('#by').hidden = !several();
  const entries = stage && plate ? legendOf(colorBy(), stage.kinds, plate) : [];
  find('.legend ul').replaceChildren(...entries.map(entry));
  paint();
}

/** Says which layer is on top, and shows everything up to it. */
function showLayer() {
  const { layerZ } = stage!.path!;
  const layer = slider.valueAsNumber;
  const height = layerZ[layer].toFixed(2);
  slider.style.setProperty('--at', `${(layer / Math.max(1, layerZ.length - 1)) * 100}%`);
  slider.ariaValueText = `Layer ${layer + 1} of ${layerZ.length}, ${height} mm`;
  find('.height b').textContent = height;
  find('.height small').textContent = `${layer + 1} of ${layerZ.length}`;
  stage!.setTop(layer);
}

function showMode() {
  const on = mode() === 'layers' && !!stage?.path;
  find('#layers').hidden = !on;
  stage?.showLayers(on);
}

/** Each time with a new canvas, for one that has lost its picture doesn't get it back. */
function draw() {
  if (!plate) return;
  stage?.dispose();
  stage = null;
  document.querySelector('canvas')?.remove();
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.ariaLabel = `${plate.name || 'The plate'} in 3D. Arrow keys turn it, plus and minus zoom, Home goes back.`;
  canvas.onkeydown = onKey;
  canvas.ondblclick = () => stage?.reset();
  find('.stage').prepend(canvas);
  picture.hidden = true;
  tell();
  try {
    stage = new Stage(canvas, plate, () => tell('The picture got lost.', 'Draw it again', draw));
  } catch (e) {
    console.warn(e);
    canvas.remove();
    // The numbers and the buttons are of use without it.
    if (picture.src) picture.hidden = false;
    else tell('The plate can’t be drawn here.');
  }
  const last = (stage?.path?.layerZ.length ?? 0) - 1;
  find('#view').hidden = last < 0;
  if (last >= 0) {
    // As far down as it was, unless there are other layers now.
    const top = slider.max === String(last) ? slider.value : String(last);
    slider.max = String(last);
    slider.value = top;
    showLayer();
  }
  stage?.setNight(dark);
  showLegend();
  showMode();
}

function describe() {
  if (!plate) return;
  const { style } = document.documentElement;
  style.setProperty('--thread', plate.accent.thread);
  style.setProperty('--button', plate.accent.button);
  style.setProperty('--on-button', plate.accent.onButton);
  const name = plate.name || 'Plate';
  find('h1').textContent = plate.plates > 1 ? `${name}, plate ${plate.plate}` : name;
  find('.result').replaceChildren(
    ...numbersOf(plate).map((words, i) => {
      const piece = document.createElement(i % 2 ? 'b' : 'span');
      piece.textContent = words;
      return piece;
    }),
  );
  const warning = find('.warning');
  warning.textContent = warningsOf(plate);
  warning.hidden = !warning.textContent;
  find('#info').hidden = false;
  offer();
}

/** Fetches and shows a plate, unless another one comes in between. */
async function load(given: Ready) {
  ready = given;
  tell(LOADING);
  try {
    const [next] = await Promise.all([fetchPlate(given), lettered]);
    if (given !== ready) return;
    if (next.version > FORMAT)
      return tell(`The slicer is newer than this view. Its newest version is at ${SITE}.`);
    plate = next;
    draw();
    describe();
  } catch (e) {
    if (given !== ready) return;
    if (e instanceof Refused)
      tell('The slicer doesn’t have this plate from earlier any more.', AS_IT_IS, again);
    else tell((e as Error).message, 'Try again', () => load(given));
  }
}

/** Takes what `show_plate` says. */
async function take(answer: Result) {
  if (answer.isError) return tell(reasonIn(answer), 'Try again', again);
  const image = answer.content?.find((c) => c.type === 'image');
  if (image) picture.src = `data:${image.mimeType};base64,${image.data}`;
  let given: Partial<Ready> = {};
  try {
    given = JSON.parse(textOf(answer));
  } catch {}
  if (given.view) return load(given as Ready);
  // A page of the slicer that has been open for long knows only pictures.
  if (!picture.src) return tell('The plate didn’t arrive.', AS_IT_IS, again);
  picture.hidden = false;
  tell();
}

async function again() {
  tell(LOADING);
  try {
    await take(await ask('show_plate', plate ? { plate: plate.plate } : wanted));
  } catch (e) {
    tell((e as Error).message, 'Try again', again);
  }
}

// ---- the buttons ----

function say(text: string, bad = false) {
  note.textContent = text;
  note.classList.toggle('bad', bad);
}

function button(label: string, doing: string, go: () => Promise<string>) {
  const it = document.createElement('button');
  it.type = 'button';
  it.textContent = label;
  it.onclick = async () => {
    const had = document.activeElement === it;
    for (const b of actions.querySelectorAll('button')) b.disabled = true;
    say(doing);
    try {
      say(await go());
    } catch (e) {
      const { message } = e as Error;
      const old = message.includes('has changed since');
      say(old ? '' : message, true);
      if (old) tell(message, AS_IT_IS, again);
    }
    // There may be other ones by now.
    offer();
    // Unless the user has gone on to something else meanwhile, like writing in the chat.
    if (!had || !document.hasFocus() || document.activeElement !== document.body) return;
    const same = [...actions.querySelectorAll('button')].find((b) => b.textContent === label);
    (same ?? find('h1')).focus();
  };
  return it;
}

async function slice(number: number): Promise<string> {
  const steps = [{ command: 'slice', input: { plate: number } }];
  for (;;) {
    const { goes_on } = await askFor<{ goes_on?: { message: string } }>('run_commands', { steps });
    if (!goes_on) break;
    const percent = /\d+(?= %)/.exec(goes_on.message);
    say(percent ? `Slicing, ${percent} %…` : 'Slicing…');
  }
  await take(await ask('show_plate', { plate: number }));
  return '';
}

async function save(number: number): Promise<string> {
  const { saved, path } = await askFor<{ saved: string; path?: string }>('save_file', {
    plate: number,
    view: ready?.view,
  });
  return path ? `Saved as ${path}` : `Saved ${saved}.`;
}

async function openInStudio(number: number): Promise<string> {
  const { opened } = await askFor<{ opened: string }>('open_in_bambu_studio', {
    plate: number,
    view: ready?.view,
  });
  return `Opened ${opened} in Bambu Studio.`;
}

function offer() {
  if (!plate) return;
  const { plate: number, path, studio = true } = plate;
  const has = (tool: string) => path && ready?.buttons?.includes(tool);
  const buttons = [
    !path && button('Slice', 'Slicing…', () => slice(number)),
    studio &&
      has('open_in_bambu_studio') &&
      button('Open in Bambu Studio', 'Opening Bambu Studio…', () => openInStudio(number)),
    has('save_file') && button('Save', 'Saving…', () => save(number)),
  ].filter((b) => !!b);
  buttons[0]?.classList.add('primary');
  actions.replaceChildren(...buttons);
}

// ---- where it is ----

const night = matchMedia('(prefers-color-scheme: dark)');
let dark = night.matches;
let whole = false;

/** Goes by what the chat says about its look and the space in it. */
function settle() {
  const context: McpUiHostContext = app.getHostContext() ?? {};
  const {
    theme,
    displayMode,
    availableDisplayModes = [],
    safeAreaInsets,
    containerDimensions,
  } = context;
  if (theme) applyDocumentTheme(theme);
  dark = theme ? theme === 'dark' : night.matches;
  whole = displayMode === 'fullscreen';
  const { classList, style } = document.documentElement;
  classList.toggle('whole', whole);
  for (const [side, px] of Object.entries(safeAreaInsets ?? {}))
    style.setProperty(`--inset-${side}`, `${px}px`);
  const most = (containerDimensions as { maxHeight?: number } | undefined)?.maxHeight;
  // Words and buttons need some of it, too.
  if (most) style.setProperty('--most', `${Math.max(200, most * 0.55)}px`);
  full.hidden = !availableDisplayModes.includes(whole ? 'inline' : 'fullscreen');
  full.title = full.ariaLabel = whole ? 'Back to the chat' : 'Full screen';
  find('#full path').setAttribute(
    'd',
    whole ? 'M8 3v5H3M12 3v5h5M8 17v-5H3M12 17v-5h5' : 'M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5',
  );
  stage?.setNight(dark);
}

function onKey(e: KeyboardEvent) {
  const keys: Record<string, () => void> = {
    ArrowLeft: () => stage?.turn(-10, 0),
    ArrowRight: () => stage?.turn(10, 0),
    ArrowUp: () => stage?.turn(0, 10),
    ArrowDown: () => stage?.turn(0, -10),
    '+': () => stage?.zoom(0.85),
    '=': () => stage?.zoom(0.85),
    '-': () => stage?.zoom(1 / 0.85),
    Home: () => stage?.reset(),
  };
  if (!keys[e.key] || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  keys[e.key]();
}

/** In the middle of a chat the wheel scrolls past the plate, until someone has taken hold of it. */
let held = false;
const box = find('.stage');
box.addEventListener('pointerdown', () => {
  held = true;
});
box.addEventListener('pointerleave', () => {
  held = false;
});
box.addEventListener(
  'wheel',
  (e) => {
    // Two fingers on a trackpad come as the wheel with ctrl.
    if (!whole && !held && !e.ctrlKey) e.stopPropagation();
  },
  { capture: true },
);

find('#view').addEventListener('change', showMode);
find('#by').addEventListener('change', showLegend);
slider.addEventListener('input', showLayer);
full.addEventListener('click', () => {
  app.requestDisplayMode({ mode: whole ? 'inline' : 'fullscreen' }).catch(console.warn);
});
night.addEventListener('change', settle);

/** The frame may not load a font, not even its own, but it may be given one. */
const lettered = (async () => {
  const bytes = Uint8Array.from(atob(letters), (letter) => letter.charCodeAt(0));
  const font = new FontFace('Recursive Variable', bytes, { weight: '300 1000' });
  document.fonts.add(await font.load());
})().catch(console.warn);

let connected = false;
const odd = setTimeout(() => {
  if (connected) tell('This takes longer than usual.', 'Ask again', again);
  else tell('This program doesn’t answer, so the plate can’t be shown here.');
}, ODD_MS);

app.addEventListener('toolinput', ({ arguments: input }) => {
  wanted = { ...input };
});
app.addEventListener('toolresult', (answer) => {
  clearTimeout(odd);
  take(answer);
});
app.addEventListener('toolcancelled', () => {
  clearTimeout(odd);
  tell('This was stopped before the plate was there.', AS_IT_IS, again);
});
app.addEventListener('hostcontextchanged', settle);
app.onteardown = async () => {
  clearTimeout(odd);
  stage?.dispose();
  stage = null;
  return {};
};

app.connect().then(
  () => {
    connected = true;
    settle();
  },
  (e: unknown) => {
    console.warn(e);
    clearTimeout(odd);
    tell('This program can’t show the plate.');
  },
);
