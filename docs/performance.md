# Performance and accuracy

Measured on an Apple M1 Pro (8 cores, 16 GB) in Chrome with the production build, on 26 December 2026.
Other programs were running, with a load of 5 to 50, so the times are on the slow side. To repeat it:
`npm run build`, `npm run preview`, then `node scripts/measure.ts file.3mf`.

## Speed

| What | Target | Measured |
|---|---|---|
| Second visit until files can be opened | under 1 s | 0.43 to 0.57 s |
| 3MF with 249,924 triangles until visible | under 0.5 s | 0.20 to 0.23 s |
| Dragging the layer slider, 1.5 million moves | 60 fps | 60 fps |
| Painting on 631,376 triangles | 60 fps | 60 fps |
| Slicing a Gridfinity bin, 200 layers | | 2.2 s, then 0.7 to 0.9 s |
| Slicing a cup in three filaments with tree supports, 593 layers | | 10.8 to 14.9 s |

## The quick preview

Milliseconds from a change until the layer on the screen is there, and until all layers are. Each change
was made with two values that were new and one that had been there before.

| | Benchy, 240 layers | | Gridfinity bin, 200 layers | |
|---|---|---|---|---|
| | Shown layer | All | Shown layer | All |
| Target | 50 | 300 | 50 | 300 |
| Opened | 36 | 204 | 38 | 236 |
| Walls | **62, 65**, 6 | 131, 165, 87 | 26, 36, 31 | 163, 188, 133 |
| Infill | 21, 17, 4 | 88, 54, 31 | 4, 4, 5 | 79, 71, 50 |
| Shell layers on top | 18, 21, 6 | 42, 46, 31 | 6, 5, 5 | 65, 65, 32 |
| Layer height | **115, 98**, 5 | 245, 169, 73 | **66, 63**, 3 | 193, 136, 52 |
| Speed | 4, 6, 4 | 22, 23, 57 | 7, 4, 2 | 36, 33, 25 |

The bold ones miss their target. Another layer height changes everything, so nothing from before can be used
again. Most of the time goes into the walls of the 16 layers that the shown one depends on.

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

## The quick preview compared with OrcaSlicer

Both for the same job: the filament altogether, the filament of each layer (how far off on average), and
how far outer walls lie apart. To repeat it: `node scripts/slice.ts --out dir file.3mf`, then
`node scripts/live.ts --against dir file.3mf`.

| | Filament | Each layer | Outer walls, 95 % | 99 % |
|---|---|---|---|---|
| Benchy | +0.6 % | 1.9 % | 0.021 mm | 0.024 mm |
| Gridfinity bin | +0.2 % | 0.4 % | 0.015 mm | 0.020 mm |
| Tube clips, three plates | −0.4, +0.5, +0.1 % | 2.8, 0.6, 1.1 % | 0.024 mm | 0.029 mm |
| Mushroom with simple supports | +1.8 % | 1.7 % | 0.000 mm | 0.000 mm |
| Arch with simple supports | −1.0 % | 1.0 % | 0.000 mm | 0.000 mm |
| Benchy with simple supports | −4.1 % | 1.9 % | 0.021 mm | 0.024 mm |

Layers are compared without their supports, because OrcaSlicer gives those a layer height of their own.

A cube with an area of denser infill, a hole or an added part is within 0.5 % of OrcaSlicer. Where areas ask
for supports or keep them away, the mushroom is within 1.9 %.

The quick preview leaves some things to OrcaSlicer, and says so when a print has them: tree supports, painted
supports and colours, rafts, lightning infill and fuzzy skin. It shows walls of even width where OrcaSlicer
would vary it (Arachne). Files for the printer never come from the quick preview.

## Prints in several colours

What the quick preview says at first, before the exact engine has sliced anything, against its result:

| | Filament changes | Time | Filament |
|---|---|---|---|
| Benchy with a painted ring | 4, really 2 | +3.2 % | +6.1 % |
| Benchy with all top sides painted | 127, really 121 | +4.0 % | +3.7 % |
| Benchy with a painted corner | 50 | +0.7 % | −0.3 % |
| Benchy in another colour from 30 mm up | 1 | −5.7 % | +0.7 % |
| Bin with a painted rim | 10, really 9 | +1.3 % | +1.7 % |
| Two boxes in two colours, one after the other | 1 | +8.6 % | −1.1 % |

After the first exact result the estimates for the same plate are corrected by what it says.

## Compared with Bambu Studio 02.09.02.65

The same project files, sliced with the settings stored in them:

| | Layers | Filament | Time |
|---|---|---|---|
| Bin, Bambu Studio | 200 | 71.11 g | 1 h 42 min |
| Bin, Alpaca Slicer | 200 | 70.99 g (−0.2 %) | 1 h 46 min (+3.6 %) |
| Cup, Bambu Studio | 593 | 311.0 g | |
| Cup, Alpaca Slicer | 593 | 310.0 g (−0.3 %) | 13 h 13 min |
| Painted Benchy, Bambu Studio | 240 | 14.73 + 1.81 g | 1 h 0 min |
| Painted Benchy, Alpaca Slicer | 240 | 14.73 + 1.82 g | 1 h 6 min (+10 %) |

The Benchy was painted here and saved as a project. Bambu Studio puts its three filament changes and its
pause at the same heights.

Known differences, which come from OrcaSlicer's engine:

- Tree supports touch the model with less support interface: 0.08 cm³ instead of 0.81 cm³ in the cup.
- Tree supports get a brim of their own, here 1.3 cm³.
- Times are estimates of two different programs. Neither was checked with a stopwatch yet.
