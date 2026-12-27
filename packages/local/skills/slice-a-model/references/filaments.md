# Which filament, on which plate

For users who ask what to print with, or whose filament and plate don't go together. Temperatures are in the presets; don't set them by hand.

| Filament       | Take it for                             | Softens at about | Watch out for                                                                                                                             |
| -------------- | --------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| PLA            | Models, prototypes, stiff parts indoors | 55 °C            | Too soft for a car in summer. Slowly gives way under constant load, so not for clamps and tight screws                                    |
| PETG           | Brackets, holders, things near water    | 70 °C            | Pulls strings, bridges sag more. Keep the spool dry                                                                                       |
| ABS, ASA       | Warm places; ASA outdoors               | 95 °C            | Warps. Needs a printer with a closed chamber (P1S, X1, H2 and others, not A1 or P1P) and fresh air in the room                            |
| TPU            | Grips, feet, seals, bumpers             | differs much     | Slow. Goes in from a spool outside, not through an AMS, unless it is one made for that                                                    |
| PC, nylon (PA) | High load, heat                         | 110 °C and more  | Must be dry, warps, needs a closed chamber                                                                                                |
| with CF or GF  | Stiff, matt parts                       | like its base    | Wears nozzles out, also those of stainless steel: needs a hardened one, 0.4 mm or larger, better 0.6. Layers hold less well to each other |

## Plates

|              | Textured PEI | High Temp | Cool | SuperTack | Engineering |
| ------------ | ------------ | --------- | ---- | --------- | ----------- |
| PLA          | yes          | yes       | yes  | yes       | differs     |
| PETG         | yes          | yes       | no   | yes       | yes         |
| ABS, ASA, PC | yes          | yes       | no   | no        | yes         |
| TPU          | yes          | yes       | yes  | no        | yes         |

As in Bambu's presets for these materials. PLA on Engineering goes on A2L, P2S, X2D and H2 printers, but not on A1, P1 and X1. Slicing refuses a pair that doesn't work ("does not support filament"). On smooth plates PETG and TPU can stick so well that they tear the surface, so glue stick goes between. On Textured PEI nothing is needed as long as it is clean: washed with water and dish soap, not touched with fingers.

## Picking the preset

```json
[
  { "command": "list_presets", "input": { "kind": "filament", "query": "petg" } },
  { "command": "set_filament", "input": { "number": 1, "preset": "Generic PETG" } }
]
```

- For another maker's spool take that maker's preset if there is one, or else the "Generic" one. A preset for a fast filament ("HF", "High Speed") on an ordinary one gives thin, weak walls, because the nozzle can't melt it that fast.
- `list_printers` says which preset goes with each loaded spool.
