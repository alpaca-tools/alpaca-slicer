import { describe, expect, it } from 'vitest';
import { bothNames, forBoth, orcaNames, toOrca } from '../src/settings/dialect.ts';

describe("Bambu Studio's names", () => {
  it('reads one setting for what Orca splits up', () => {
    expect(toOrca({ wall_filament: '2', layer_height: '0.2' }, 'object')).toEqual({
      outer_wall_filament_id: '2',
      inner_wall_filament_id: '2',
      layer_height: '0.2',
    });
    expect(orcaNames('wall_filament')).toEqual([
      'outer_wall_filament_id',
      'inner_wall_filament_id',
    ]);
  });

  it('knows that 1 used to stand for the filament of the object', () => {
    expect(toOrca({ sparse_infill_filament: '1' }, 'project')).toEqual({
      sparse_infill_filament_id: '0',
    });
    expect(toOrca({ sparse_infill_filament: '1' }, 'object')).toEqual({
      sparse_infill_filament_id: '1',
    });
  });

  it('translates values, also in lists', () => {
    expect(
      toOrca(
        {
          top_one_wall_type: 'not apply',
          sparse_infill_pattern: 'zig-zag',
          support_style: 'tree_organic',
          ensure_vertical_shell_thickness: '1',
          chamber_temperatures: ['60', '0'],
          reduce_infill_retraction_mode: 'Auto',
        },
        'project',
      ),
    ).toEqual({
      only_one_wall_top: '0',
      sparse_infill_pattern: 'rectilinear',
      support_style: 'organic',
      ensure_vertical_shell_thickness: 'ensure_all',
      chamber_temperature: ['60', '0'],
    });
  });

  it('prefers the name of Orca where a file has both', () => {
    expect(toOrca({ infill_anchor: '3', sparse_infill_anchor: '4' }, 'project')).toEqual({
      infill_anchor: '3',
    });
  });

  it('gets back what it wrote', () => {
    const settings = {
      outer_wall_filament_id: '1',
      inner_wall_filament_id: '3',
      only_one_wall_top: '0',
      reduce_infill_retraction: '1',
      wipe_tower_wall_type: 'cone',
      ironing_pattern: 'rectilinear',
      sparse_infill_pattern: 'lateral-lattice',
      support_style: 'organic',
      ensure_vertical_shell_thickness: 'ensure_moderate',
      enable_arc_fitting: 'enabled',
      constructor: 'x',
    };
    const written = forBoth(settings);
    expect(written).toMatchObject({
      wall_filament: '1',
      top_one_wall_type: 'not apply',
      reduce_infill_retraction_mode: 'Enabled',
      prime_tower_rib_wall: '0',
      ironing_pattern: 'zig-zag',
      sparse_infill_pattern: '2dlattice',
      support_style: 'tree_organic',
      ensure_vertical_shell_thickness: 'partial',
      enable_arc_fitting: '1',
    });
    expect(toOrca(written, 'object')).toEqual(settings);
  });

  it('lists changes under both names', () => {
    expect(bothNames(['wall_loops', 'support_ironing', 'prime_volume'])).toEqual([
      'enable_support_ironing',
      'support_ironing',
      'wall_loops',
    ]);
  });
});
