<h1 align="center">Alpaca Slicer</h1>

<p align="center">
  <b>Drop a 3D file, change what matters, print. All in your browser.</b>
</p>

<p align="center">
  <a href="https://alpaca-tools.github.io/alpaca-slicer/"><b>Open Alpaca Slicer</b></a>
</p>

<p align="center">
  <a href="https://alpaca-tools.github.io/alpaca-slicer/"><img src="docs/layers.webp" alt="A storage bin cut open at layer 124 of 200. Below it stands: Print on A1 in PLA Basic with 0.20 mm layers, 2 walls, 15 % grid infill, no supports and a brim if needed. Takes 1 h 46 min and 71 g." width="100%"></a>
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

- Opens 3MF, STL and OBJ. Projects from Bambu Studio, OrcaSlicer and MakerWorld keep their plates, colours
  and the settings of their designer.
- Prints on Bambu Lab printers. The profiles are the ones OrcaSlicer comes with.
- Moves, turns, scales and arranges models, lays them on a face, or finds the side that prints best.
- Lets the layers follow the shape: thin where a surface slopes, thick where walls are upright. The model shows
  in colour how thick they get.
- Paints models in several colours, or goes on in another one from a layer up. The time and the filament that
  the changes cost are there before you print.
- Pauses at a layer, for magnets or nuts.
- Paints where supports go, where the seam runs and which walls get a rough surface.
- Gives an object, or just one area of it, settings of its own. The same areas cut holes, and ask for supports
  or keep them away.
- Cuts models in two, straight or at a slant, with pins, pegs or snaps to put them together again.
- Shows every layer by line type, speed, layer time, filament, height or width.
- Saves `.gcode.3mf` for the printer, plain G-code, or the project as 3MF.

## For agents

Everything you can click is also a command, and agents get the same ones. In a browser with
[WebMCP](https://github.com/webmachinelearning/webmcp) they appear as tools, for example `slicer_open_model`,
`slicer_change_settings` and `slicer_slice`. Agents that drive a page directly find them in the console:

```js
alpaca.commands();
await alpaca.run('add_shape', { shape: 'box', size_mm: [20, 20, 20] });
await alpaca.run('change_settings', { settings: { wall_loops: 3 } });
await alpaca.run('set_filament', { number: 2, color: '#d22630' });
await alpaca.run('paint_object', { filament: 2, facing: 'up' });
await alpaca.run('slice');
```

## How fast it is

On an Apple M1 Pro a second visit is ready in half a second, and a model with 250,000 triangles appears in 0.2
seconds. After a change, the quick preview shows all layers of a Benchy in 0.05 to 0.25 seconds, and the exact
slice takes about 1.5. The filament is within 0.3 % of what Bambu Studio says for the same project.
[All measurements](docs/performance.md), with the known differences.

## Run it yourself

You need Node.js 22 or newer.

```sh
git clone https://github.com/alpaca-tools/alpaca-slicer.git
cd alpaca-slicer
npm install
npm run engine   # downloads the slicing engine, pinned in engine.lock.json
npm run dev
```

`npm test` runs the unit tests, `npm run test:e2e` the browser tests against the build from `npm run build`.

## License

[AGPL-3.0-or-later](LICENSE), like OrcaSlicer. [NOTICE.md](NOTICE.md) names the projects it is built on.
Alpaca Slicer is not affiliated with Bambu Lab, OrcaSlicer or Prusa Research.
