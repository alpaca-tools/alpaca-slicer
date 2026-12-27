# When a print came out wrong

Ask for a photo and for filament, printer and plate. Go from the top: the first causes are the likely ones and cost nothing. Change one thing, print a small piece, and go on from there.

| What it looks like                 | Likely causes, in this order                                | Settings that help                                                              |
| ---------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Doesn't stick to the bed           | Grease on the plate, wrong plate chosen, too little contact | `brim_type` "outer_only", `initial_layer_speed` 30                              |
| Corners lift                       | Draught, dirty plate, large flat part in ABS or ASA         | `brim_width` 8 with `brim_type` "outer_only"                                    |
| Fine threads between parts         | Damp filament, most of all PETG and TPU                     | Dry it. Then `nozzle_temperature` 5 to 10 °C lower, `reduce_crossing_wall` true |
| Rough, drooping undersides         | Too flat without supports                                   | Turn it, or supports                                                            |
| Knocked over, or a layer has moved | Came loose from the bed, or the nozzle hit a curled edge    | Brim, supports under flat slopes, another infill than "grid"                    |
| Splits between layers              | Too cold, too much wind, load across the layers             | Turn it. `nozzle_temperature` 5 to 10 °C higher                                 |
| Ripples beside edges               | Speed, a table that shakes                                  | `outer_wall_speed` 60 to 100                                                    |
| Gaps in the top                    | Too few top layers over thin infill                         | `top_shell_layers` 6, `sparse_infill_density` "20%"                             |
| Small tips melted, soft shapes     | Layers too short to cool                                    | Print two or more at once. `slow_down_layer_time` up                            |
| First layer stands out             | Pressed flat by the weight above                            | `elefant_foot_compensation` 0.05 to 0.1 more than it is                                                |
| Holes too small                    | Usual with printed circles                                  | `xy_hole_compensation` 0.1                                                      |
| Thin, spongy walls                 | Filament can't melt that fast, or a clogged nozzle          | A preset that fits the filament                                                 |
| Blobs along a line                 | The seam                                                    | `seam_position` "back", or paint it                                             |
| Other colour shines through        | Too little purged                                           | `set_purge_volume` with a larger factor                                         |

Temperatures belong to a filament, so they need its number:

```json
[
  {
    "command": "change_settings",
    "input": { "filament": 1, "settings": { "nozzle_temperature": 215 } }
  }
]
```

Stay within `nozzle_temperature_range_low` and `nozzle_temperature_range_high`; `get_settings` with these `keys` shows them.

If grease, damp or a worn nozzle is the cause, no setting repairs it. Say so and don't turn knobs.
