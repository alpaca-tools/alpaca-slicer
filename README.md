<h1 align="center">Alpaca Slicer</h1>

<p align="center">
  <b>Drop a 3D file, change what matters, print. All in your browser.</b>
</p>

<p align="center">
  <a href="https://slicer.alpacatools.org/"><b>Open Alpaca Slicer</b></a>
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

Your print is one sentence: _Print on A1 in PLA Basic with 0.20 mm layers, 2 walls, 15 % grid infill, no
supports and a brim if needed._ Click a word to change it, and the layers follow at once. That is a quick
preview; the exact slice replaces it a moment later, and only that one goes to your printer.

The exact slice comes from the engine of [OrcaSlicer](https://github.com/OrcaSlicer/OrcaSlicer), compiled
for the browser, with all of its settings. They stay out of the way until you search for them.

Your models never leave your computer. There is no account and no upload, and after the first visit it
works offline.

> [!NOTE]
> This is an early version. Look through the layers before you print.

## What it does

<table>
  <tr>
    <td width="50%"><img src="docs/strong.webp" alt="An alpaca with two hatched places, number 1 on its chest and number 2 on an ear"><br>Stronger where you click</td>
    <td width="50%"><img src="docs/heights.webp" alt="The alpaca with stripes from blue to red, blue where a surface slopes"><br>Thin layers where the shape needs them</td>
  </tr>
  <tr>
    <td><img src="docs/cut.webp" alt="A plane goes through the alpaca at 25.3 mm, and the half above it is see-through"><br>Cuts, with pegs to join the halves</td>
    <td><img src="docs/paint.webp" alt="A white alpaca with orange glasses and dark eyes, under a round brush"><br>Several colours, painted on</td>
  </tr>
</table>

- Opens 3MF, STL and OBJ. Projects from Bambu Studio, OrcaSlicer and MakerWorld keep their plates, colours
  and the settings of their designer.
- Prints on Bambu Lab printers. The profiles are the ones OrcaSlicer comes with.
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
- Saves `.gcode.3mf` for the printer, plain G-code, or the project as 3MF.
- [On your own computer](#with-your-printers) it also hands the plate to Bambu Studio or to your printer, and
  knows which filaments are loaded.
- Lets [Claude and other agents](#for-agents) do all of this while you watch.

## For agents

**Add MCP** at the top right brings Claude and other agents into the slicer. For the Claude app it is an extension
that you download and open, for VS Code and Grok Build (was Cursor) a click, and for Claude Code a line in the
terminal:

```sh
claude mcp add -s user alpaca-slicer -- npx -y https://slicer.alpacatools.org/alpaca-slicer.tgz
```

Any other program that speaks MCP takes the part after `--`. Then ask, for example: _Open the newest model in my
downloads, make its hook stronger and slice it._ The agent works in the tab that you have connected, or opens the
slicer for you. You see every step and can undo it.

- `open_model` opens a file from your computer or the web.
- `run_commands` does what you can click, several steps at once. `describe_commands` explains the steps. Only the
  presets that you have saved are out of its reach: it adds new ones, but never changes or deletes yours.
- `get_project` and `take_picture` look at what is there: sizes, settings, times and grams, and the models or the
  layers from any side, with rulers to measure by.
- `save_file` saves the plate or the project, and never replaces a file. `open_in_bambu_studio` opens the plate there.
- `list_printers`, `save_to_printer` and `start_print` come along when [your printers](#with-your-printers) are set
  up. A print only starts when you click for it.

What this adds is a small program on your computer. It hands your agent's wishes to the page in your browser, where
all the work happens, and no other website can use it. Your files stay on your computer. What the agent looks at,
like names, sizes and pictures of your models, goes to whoever runs that agent.

Agents that live in the browser don't need it. With [WebMCP](https://github.com/webmachinelearning/webmcp) they find
the same commands as tools, for example `slicer_open_model`, `slicer_change_settings` and `slicer_slice`. Chrome has
it behind a switch for now: `chrome://flags/#enable-webmcp-testing`. And in the console there is:

```js
alpaca.commands();
await alpaca.run('add_shape', { shape: 'box', size_mm: [20, 20, 20] });
await alpaca.run('change_settings', { settings: { wall_loops: 3 } });
await alpaca.run('strengthen', { center_mm: [138, 128, 10], size_mm: 12 });
await alpaca.run('set_filament', { number: 2, color: '#d22630' });
await alpaca.run('paint_object', { filament: 2, facing: 'up' });
await alpaca.run('slice');
```

## With your printers

A website can't reach Bambu Studio or your printers. The same app can when it runs on your computer. You need
[Node.js](https://nodejs.org) 22.18 or newer:

```sh
git clone https://github.com/alpaca-tools/alpaca-slicer.git
cd alpaca-slicer
npm install
npm start
```

**Open in Bambu Studio** then takes the place of the download. For the rest, list your printers in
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

- The filament menu shows the spools that are loaded, so that one click takes over their material and colour.
- **Save on a1's SD card** puts the plate on the printer, also in cloud mode. You start it on the display.
- **Print on a1** starts it right away. For that the printer needs LAN Only and Developer Mode, and its entry
  `"developer_mode": true`. The app shows which spool prints what and waits for your click, every time.

Addresses and access codes stay in that file and never reach the page. The server answers to this computer
only, and to no other website. It also checks that a printer is the one with that serial number before it sends
the code.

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
`node scripts/slice.ts file.3mf` slices without a browser, `node scripts/measure.ts` measures the speed, and
`node scripts/pictures.ts` makes the pictures on this page. The alpaca is ours, from `scripts/alpaca.ts`, and
free to use for anything ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

## License

[AGPL-3.0-or-later](LICENSE), like OrcaSlicer. [NOTICE.md](NOTICE.md) names the projects it is built on.
Alpaca Slicer is not affiliated with Bambu Lab, OrcaSlicer or Prusa Research.
