# Alpaca Slicer

Copyright (C) 2026 Jonathan Hornung

Licensed under the GNU Affero General Public License, version 3 or later. See `LICENSE`. The source is
at https://github.com/alpaca-tools/alpaca-slicer.

## Built on

- **OrcaSlicer** (https://github.com/OrcaSlicer/OrcaSlicer), AGPL-3.0: the slicing engine, the settings
  and the printer, process and filament profiles. OrcaSlicer is based on Bambu Studio by Bambu Lab, which
  is based on PrusaSlicer by Prusa Research, which is based on Slic3r by Alessandro Ranellucci and the
  RepRap community.
- **orcaslicer-wasm** by Josh TheDerf (https://github.com/JoshTheDerf/orcaslicer-wasm), AGPL-3.0: the port
  of OrcaSlicer to WebAssembly. The build used here comes from
  https://github.com/alpaca-tools/orcaslicer-wasm.
- **CubbySlicer** by Josh TheDerf (https://github.com/JoshTheDerf/cubbyslicer), AGPL-3.0: the way of
  talking to the engine, of resolving presets and of writing 3MF files follows it, and so does the order
  of the settings pages.
- **Clipper2** by Angus Johnson (https://github.com/AngusJohnson/Clipper2), Boost Software License 1.0: the
  flat geometry of the quick preview, compiled for the browser by Erik Sombroek
  (https://github.com/ErikSom/Clipper2-WASM).

- **Bambu Studio** by Bambu Lab (https://github.com/bambulab/BambuStudio), AGPL-3.0: the root certificates in
  `packages/local/bambu-ca.pem`, by which the server on your computer recognizes a printer.

The quick preview is written for this project. It follows OrcaSlicer's rules, in places step by step, so
that both show the same print.

Alpaca Slicer is not affiliated with Bambu Lab, OrcaSlicer or Prusa Research. Bambu Lab, Bambu Studio and
the names of printers and filaments are trademarks of their owners.
