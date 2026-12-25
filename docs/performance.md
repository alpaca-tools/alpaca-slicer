# Performance and accuracy

Measured on an Apple M1 Pro (8 cores, 16 GB) in Chrome with the production build, on 26 December 2026.
Other programs were running, with a load of 8 to 50, so the slicing times are on the slow side. To repeat
it: `npm run build`, `npm run preview`, then `node scripts/measure.ts file.3mf`.

## Speed

| What | Target | Measured |
|---|---|---|
| Second visit until files can be opened | under 1 s | 0.43 to 0.53 s |
| 3MF with 249,924 triangles until visible | under 0.5 s | 0.20 to 0.23 s |
| Dragging the layer slider, 1.5 million moves | 60 fps | 60 fps |
| Slicing a Gridfinity bin, 200 layers | | 2.2 s, then 0.7 to 0.9 s |
| Slicing a cup in three filaments with tree supports, 593 layers | | 10.8 to 14.9 s |

## The engine's builds

The same bin in Node, under load. The threaded builds took turns, best of six runs each; one thread ran once:

| Build | Time | Memory |
|---|---|---|
| One thread | 3.3 s | 154 MB |
| Threads, Emscripten's allocator plus our cache per thread | 2.4 s | 266 MB |
| Threads, mimalloc | 2.2 s | 0.9 to 1.0 GB |

The cup needs 1.2 GB with our cache. With mimalloc it reached the 4 GB that WebAssembly allows, and
stopped. A browser without threads uses the build with one thread, and so does the app when the threaded
build fails.

## Compared with Bambu Studio 02.09.02.65

The same project files, sliced with the settings stored in them:

| | Layers | Filament | Time |
|---|---|---|---|
| Bin, Bambu Studio | 200 | 71.11 g | 1 h 42 min |
| Bin, Alpaca Slicer | 200 | 70.99 g (−0.2 %) | 1 h 46 min (+3.6 %) |
| Cup, Bambu Studio | 593 | 311.0 g | |
| Cup, Alpaca Slicer | 593 | 310.0 g (−0.3 %) | 13 h 13 min |

Known differences, which come from OrcaSlicer's engine:

- Tree supports touch the model with less support interface: 0.08 cm³ instead of 0.81 cm³ in the cup.
- Tree supports get a brim of their own, here 1.3 cm³.
- Times are estimates of two different programs. Neither was checked with a stopwatch yet.
