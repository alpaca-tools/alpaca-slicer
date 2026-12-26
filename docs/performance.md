# Performance and accuracy

Measured on an Apple M1 Pro (8 cores, 16 GB) in Chrome with the production build, on 26 December 2026.
Other programs were running, with a load of 5 to 50, so the times are on the slow side. To repeat it:
`npm run build`, `npm run preview`, then `node scripts/measure.ts file.3mf`.

## Speed

| What | Target | Measured |
|---|---|---|
| Second visit until files can be opened | under 1 s | 0.43 to 0.70 s |
| 3MF with 249,924 triangles until visible | under 0.5 s | 0.20 to 0.26 s |
| Dragging the layer slider, 1.5 million moves | 60 fps | 60 fps |
| Painting on 631,376 triangles | 60 fps | 60 fps |
| Slicing a Gridfinity bin, 200 layers | | 2.2 to 3.0 s, then 0.7 to 1.3 s |
| Slicing a cup in three filaments with tree supports, 593 layers | | 10.8 to 14.9 s |

## The quick preview

Milliseconds from a change until the layer on the screen is there, and until all layers are. Each change
was made with two values that were new and one that had been there before. These are the medians of four
runs under a load of 15 to 30.

| | Benchy, 240 layers | | Gridfinity bin, 200 layers | |
|---|---|---|---|---|
| | Shown layer | All | Shown layer | All |
| Target | 50 | 300 | 50 | 300 |
| Opened | **62** | **343** | 49 | 291 |
| Walls | **95, 88**, 4 | 194, 188, 122 | 41, 35, 23 | 194, 170, 130 |
| Infill | 24, 27, 6 | 88, 78, 28 | 6, 7, 4 | 77, 65, 49 |
| Shell layers on top | 17, 18, 6 | 58, 52, 33 | 4, 5, 4 | 54, 40, 33 |
| Layer height | **160, 102**, 4 | **348**, 198, 89 | 43, 37, 4 | 247, 165, 66 |
| Speed | 6, 7, 4 | 35, 25, 41 | 5, 7, 4 | 49, 30, 29 |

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
| Tube clips, three plates | +1.0, +2.6, +2.0 % | 2.3, 2.8, 2.4 % | 0.013 mm | 0.019 mm |
| Mushroom with simple supports | +1.8 % | 1.7 % | 0.000 mm | 0.000 mm |
| Arch with simple supports | −1.0 % | 1.0 % | 0.000 mm | 0.000 mm |
| Benchy with simple supports | −4.1 % | 1.9 % | 0.021 mm | 0.024 mm |

Layers are compared without their supports, because OrcaSlicer gives those a layer height of their own.

A cube with an area of denser infill, a hole or an added part is within 0.5 % of OrcaSlicer. Where areas ask
for supports or keep them away, the mushroom is within 1.9 %.

The time that it tells at first was compared for 15 plates, most of them from MakerWorld projects. It is 3 %
off on average and 18 % at worst, for a small part with many short lines.

The quick preview leaves some things to OrcaSlicer, and says so when a print has them: tree supports, painted
supports and colours, rafts, lightning infill and fuzzy skin. It shows walls of even width where OrcaSlicer
would vary it (Arachne). Files for the printer never come from the quick preview.

## Prints in several colours

What the quick preview says at first, before the exact engine has sliced anything, against its result:

| | Filament changes | Time | Filament |
|---|---|---|---|
| Benchy with a painted ring | 4, really 2 | +2.4 % | +6.1 % |
| Benchy with all top sides painted | 127, really 121 | +4.0 % | +3.7 % |
| Benchy with a painted corner | 50 | +0.4 % | −0.3 % |
| Benchy in another colour from 30 mm up | 1 | −6.5 % | +0.7 % |
| Bin with a painted rim | 10, really 9 | −2.6 % | +1.7 % |
| Two boxes in two colours, one after the other | 1 | 0.0 % | −1.1 % |

After the first exact result the estimates for the same plate are corrected by what it says.

## Compared with Bambu Studio 02.09.02.65

The same project files, sliced with the settings stored in them:

| | Layers | Filament | Time |
|---|---|---|---|
| Bin, Bambu Studio | 200 | 71.11 g | 1 h 42 min |
| Bin, Alpaca Slicer | 200 | 70.99 g (−0.2 %) | 1 h 44 min (+1.9 %) |
| Cup, Bambu Studio | 593 | 311.0 g | 12 h 57 min |
| Cup, Alpaca Slicer | 593 | 310.6 g (−0.1 %) | 12 h 57 min (±0 %) |
| Painted Benchy, Bambu Studio | 240 | 14.73 + 1.81 g | 1 h 0 min |
| Painted Benchy, Alpaca Slicer | 240 | 14.73 + 1.82 g | 1 h 5 min (+8 %) |

The Benchy was painted here and saved as a project. Bambu Studio puts its three filament changes and its
pause at the same heights.

Twelve plates of seven downloaded projects were compared too. Their times are between 6.8 % shorter and
1.8 % longer, and they need between 1.9 % less and 0.1 % more filament. Two with tall tree supports need
3.3 % and 4.8 % more.

Known differences, which come from OrcaSlicer's engine:

- Tree supports get two walls where their trunks are thick, and a brim of their own, 1.1 cm³ in the cup.
- They touch the model with less support interface: 0.07 cm³ instead of 0.73 cm³ in the cup.
- Long flat parts get a brim more often when the settings leave that to the program.
- The prime tower and timelapse pictures don't count as time to cool. Small layers in several colours are
  printed more slowly because of that, which makes up most of the 8 % in the painted Benchy.
- Times are estimates of two different programs. Neither was checked with a stopwatch yet.
