<h1 align="center">Alpaca Slicer</h1>

<p align="center">
  <b>The easy 3D-printing slicer, for you and for your agent.</b><br>
  Click it together in your browser, or tell Claude what you want. For Bambu Lab, Prusa, Creality and many more.
</p>

<p align="center">
  <a href="https://slicer.alpacatools.org/"><b>Open it in your browser</b></a> · <a href="#add-it-to-your-agent"><b>Add it to your agent</b></a>
</p>

<p align="center">
  <a href="https://slicer.alpacatools.org/">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/layers.webp">
      <img src="docs/film.webp" alt="An alpaca with glasses grows out of the build plate. Its layers come off from the top until the infill shows. A click on “15 % grid” in the sentence below opens a menu, and the infill changes while the slider moves." width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/alpaca-tools/alpaca-slicer/actions/workflows/ci.yml"><img src="https://github.com/alpaca-tools/alpaca-slicer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="AGPL-3.0 license"></a>
</p>

Slicers have hundreds of settings, and most prints need three of them. Alpaca Slicer shows you those, and keeps the
rest where you find it. There are two ways to use it, and you can change between them in the middle of a print:

- **Do it yourself.** [Open the page](https://slicer.alpacatools.org/) and drop a file. Your print is one sentence:
  _Print on A1 in PLA Basic with 0.20 mm layers, 2 walls, 15 % grid infill, no supports and a brim if needed._ Click a
  word to change it, and the layers follow at once. No install, no account.
- **Let your agent do it.** _“Open the newest model in my downloads, make its hook stronger and slice it.”_ Everything
  that you can click is there for Claude and other agents, too, over [MCP](https://modelcontextprotocol.io). They
  measure the model, choose the settings, look at the result from all sides and say what it costs in time and filament.

Both work on the same plate. You see every step of your agent, can undo it, and go on by yourself. And your files stay
on your computer either way.

The exact slice comes from the engine of [OrcaSlicer](https://github.com/OrcaSlicer/OrcaSlicer), compiled for the
browser, with all of its settings.

> [!NOTE]
> This is an early version. Look through the layers before you print, above all on a printer that isn't from Bambu
> Lab: those are new here. A test cube was sliced and checked for every one of them, but not printed.

## Just open it

[slicer.alpacatools.org](https://slicer.alpacatools.org/) is the whole slicer as a page. The layers that follow your
clicks are a quick preview; the exact slice replaces them a moment later, and only that one goes to your printer. All
other settings stay out of the way until you search for them.

Your models never leave your computer. There is no upload, and after the first visit it works offline.

## Your printer

Alpaca Slicer has the profiles that OrcaSlicer comes with: all printers of Bambu Lab, and more than 300 models of others,
like Prusa, Creality, Elegoo, Anycubic, Qidi, Sovol, Voron, Artillery, Snapmaker and Anker. If yours is missing, take
“Generic Klipper Printer” or “Generic Marlin Printer” and set the size of its bed.

|                                  | Bambu Lab                           | Others                          |
| -------------------------------- | ----------------------------------- | ------------------------------- |
| Slices, with all tools           | yes                                 | yes                             |
| Saves for the printer            | `.gcode.3mf` or G-code              | G-code                          |
| Sends it there                   | [yes](#with-your-bambu-lab-printer) | not yet, so copy the file to it |
| Knows which filaments are loaded | [yes](#with-your-bambu-lab-printer) | not yet                         |

Not there yet: printers with a round bed, with several nozzles or tool heads, with a belt, and those that count from the
middle of their bed, like the Flashforge Adventurer 5M.

## Add it to your agent

|                                      |                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **Claude app**                       | [Download the extension](https://slicer.alpacatools.org/alpaca-slicer.mcpb), open it and choose Install             |
| **Claude Code**                      | `claude mcp add -s user alpaca-slicer -- npx -y --fetch-retries=0 https://slicer.alpacatools.org/alpaca-slicer.tgz` |
| **VS Code, Grok Build** (was Cursor) | **Add MCP** at the top right of [the slicer](https://slicer.alpacatools.org/), then a click                         |
| **Others**                           | `npx -y --fetch-retries=0 https://slicer.alpacatools.org/alpaca-slicer.tgz` as a local server (stdio)               |

All but the Claude app need [Node.js](https://nodejs.org) 20 or newer. `--fetch-retries=0` lets the program start in
seconds when there is no network, with the copy that `npx` has. Without it, that takes more than a minute.

### Get a new version

The slicer itself is always the newest. The small program that brings your agent to it stays as you have added it,
and its fixes only arrive when you renew it. Your agent tells you when there is a new version, and **Add MCP** in the
slicer does, too.

- **Claude app:** [download the extension](https://slicer.alpacatools.org/alpaca-slicer.mcpb) again and install it.
- **All others:** run this, then restart the program that your agent runs in. Otherwise `npx` goes on with the copy
  that it has loaded first.

  ```sh
  npx -y npm@11 cache npx rm bc4422875b6e18b7
  ```

### With a window, or without

As it comes, the agent works in the slicer in your browser: in the tab that you have connected, or in one that it
opens for you. You see every step, can undo it, and can go on by yourself at any time.

With `--headless` at the end of the line, nothing opens. The agent has a slicer of its own in the background, and
shows you the plate in the conversation, where your program can do that. In the Claude app this is a setting of the extension, **Work without a
window**. On Linux without a screen, like on a server or in a container, it works like this by itself.

- It needs Chrome, Chromium, Edge or Brave. `ALPACA_BROWSER` says where that is, if it isn't found.
- It starts with an empty plate and ends with the program that started it. Conversations in the same program may share
  it. To keep the work, have the agent save the project.
- What it needs of the slicer comes from the website the first time. After that it is on your computer.
- `ALPACA_HEADLESS` set to `1` or `0` decides it, too.

### What the agent gets

- **Tools.** `open_model` opens a file from your computer or the web. `run_commands` does what you can click, several
  steps at once, and `describe_commands` explains the steps. `get_project` and `take_picture` look at what is there:
  sizes, settings, times and grams, and the models or the layers from any side, with rulers to measure by.
  `save_file` saves the plate or the project, and never replaces a file. `open_in_bambu_studio` opens the plate there,
  if it is for one of Bambu Lab's printers.
- **A view of the plate**, right in the conversation. Where the program has
  [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), `show_plate` lets you turn the plate, go through its
  layers and save it. Elsewhere your agent gets a picture. Without a window, that is a file as well, and your agent can
  open it for you.
- **Skills** that say how to do things well: slicing a model from start to end, making parts stronger, supports and
  overhangs, printing in colours, and fine-tuning the quality. They come over MCP. Programs that don't know skills
  yet read them with `get_guide`.
- **Your Bambu Lab printers**, once [they are set up](#with-your-bambu-lab-printer): `list_printers`, `save_to_printer` and `start_print`.
  A print only starts when you say yes to it, in the slicer or, without a window, in a form of your agent's program.
  If that program has no such forms, it doesn't start.

Only the presets that you have saved are out of its reach: it adds new ones, but never changes or deletes yours.

What runs on your computer is a small program. It hands your agent's wishes to the page in your browser, where all the
work happens, and no other website can use it. Your files stay on your computer. What the agent looks at, like names,
sizes and pictures of your models, goes to whoever runs that agent.

### Agents in the browser

Agents that live in the browser don't need any of this. With [WebMCP](https://github.com/webmachinelearning/webmcp)
they find the same commands as tools, for example `slicer_open_model`, `slicer_change_settings` and `slicer_slice`.
Chrome has it behind a switch for now: `chrome://flags/#enable-webmcp-testing`. And in the console there is:

```js
alpaca.commands();
await alpaca.run('add_shape', { shape: 'box', size_mm: [20, 20, 20] });
await alpaca.run('change_settings', { settings: { wall_loops: 3 } });
await alpaca.run('strengthen', { center_mm: [138, 128, 10], size_mm: 12 });
await alpaca.run('set_filament', { number: 2, color: '#d22630' });
await alpaca.run('paint_object', { filament: 2, facing: 'up' });
await alpaca.run('slice');
```

## What it does

For you and for agents alike:

<table>
  <tr>
    <td width="50%"><img src="docs/strong.webp" alt="An alpaca with two hatched places, number 1 on its chest and number 2 on an ear"><br>Stronger where you click</td>
    <td width="50%"><img src="docs/heights.webp" alt="The alpaca with stripes from blue to red, blue where a surface slopes"><br>Thin layers where the shape needs them</td>
  </tr>
  <tr>
    <td><img src="docs/cut.webp" alt="A plane goes through the alpaca at 72.4 mm, and the half above it is see-through"><br>Cuts, with pegs to join the halves</td>
    <td><img src="docs/paint.webp" alt="A white alpaca with orange glasses and dark eyes, under a round brush"><br>Several colours, painted on</td>
  </tr>
</table>

- Opens 3MF, STL and OBJ. Projects from Bambu Studio, OrcaSlicer and MakerWorld keep their plates, colours
  and the settings of their designer.
- Knows [the printers of many makers](#your-printer), with the profiles that OrcaSlicer comes with.
- Moves, turns, scales and arranges models, lays them on a face, or finds the side that prints best.
- Puts several objects on one plate, or on several plates in one project. Each plate is sliced and saved by
  itself.
- Makes a spot stronger with a click, where a print would break or a screw goes in. It is filled there, and
  nothing of it shows on the outside. A click into a hole fills what is around it. Every spot can be moved and
  changed by itself.
- Lets the layers follow the shape: thin where a surface slopes, thick where walls are upright. The model shows
  in colour how thick they get.
- Paints models in several colours, or goes on in another one from a layer up. The time and the filament that
  the changes cost are there before you print.
- Pauses at a layer, for magnets or nuts.
- Paints where supports go, where the seam runs and which walls get a rough surface.
- Gives an object, or just one area of it, settings of its own. The same areas cut holes, and ask for supports
  or keep them away. They go along when the object moves, turns or grows.
- Cuts models in two, straight or at a slant, with pins, pegs or snaps to put them together again.
- Shows every layer by line type, speed, layer time, filament, height or width.
- Saves the file for your printer, or the project as 3MF.
- [On your computer](#with-your-bambu-lab-printer) it also hands the plate to Bambu Studio or to your Bambu Lab
  printer, and knows which filaments are loaded.

## With your Bambu Lab printer

A website can't reach Bambu Studio or your printers. Your agent's slicer can, because it runs on your computer. So can
the same app without an agent. You need [Node.js](https://nodejs.org) 22.18 or newer:

```sh
git clone https://github.com/alpaca-tools/alpaca-slicer.git
cd alpaca-slicer
npm install
npm start
```

**Open in Bambu Studio** then takes the place of the download. For the rest, also with an agent, list your printers in
`~/.config/alpaca-slicer/printers.json`. The printer's display shows its address and access code in the network
settings, and its serial number in the device settings.

```json
{
  "a1": {
    "host": "192.168.1.50",
    "serial": "0123456789ABCDE",
    "access_code": "12345678",
    "model": "A1"
  }
}
```

- An agent that works in a tab of the website can open the plate in Bambu Studio, but can't reach your printers. For
  that, save the project, open it at <http://localhost:5296> while your agent is running, and choose **Work in this
  tab** in the menu. Or let the agent work without a window.
- The filament menu shows the spools that are loaded, so that one click takes over their material and colour.
- **Save on a1's SD card** puts the plate on the printer, also in cloud mode. You start it on the display.
- **Print on a1** starts it right away. For that the printer needs LAN Only and Developer Mode, and its entry
  `"developer_mode": true`. The app shows which spool prints what and waits for your click, every time.

Addresses and access codes stay in that file and never reach the page. The server answers to this computer
only, and to no other website. It also turns away other users of the same computer.
Only in WSL it can't tell them apart, so don't run it there while others use the computer. Before it sends the code,
it checks that a printer is the one with that serial number.

## How fast it is

On an Apple M1 Pro with other programs running, a second visit is ready in 0.4 to 0.7 seconds, and a model with
250,000 triangles appears in about 0.2. After a change, the quick preview shows all layers of a Benchy in 0.03 to
0.35 seconds, and the exact slice takes about 1.8. For most projects the filament is within 2 % and the time
within 7 % of what Bambu Studio says. [All measurements](docs/performance.md), with the known differences.

## Work on it

After `npm install`:

```sh
npm run engine   # downloads the slicing engine, pinned in engine.lock.json
npm run dev
```

`npm test` runs the unit tests, `npm run test:e2e` the browser tests against the build from `npm run build`.
`node scripts/slice.ts file.3mf` slices without a browser, `node scripts/printers.ts` slices a cube for every
printer and checks the G-code, `node scripts/measure.ts` measures the speed, and
`node scripts/pictures.ts` makes the pictures on this page. The alpacas are ours, from `scripts/alpaca.ts`, and
free to use for anything ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

## License

[AGPL-3.0-or-later](LICENSE), like OrcaSlicer. [NOTICE.md](NOTICE.md) names the projects it is built on.
Alpaca Slicer is not affiliated with OrcaSlicer, Bambu Lab, Prusa Research or any other maker of printers.
