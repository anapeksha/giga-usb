import { describe, expect, it } from 'vitest';
import { createSolidTable, getCoreRowModel, type VisibilityState } from './table';

describe('Solid 2 table core boundary', () => {
  it('preserves live data getters through core option merging and same-count replacement', () => {
    let data = [{ id: 'first', value: 1 }];
    const table = createSolidTable({
      get data() {
        return data;
      },
      columns: [{ accessorKey: 'value' }],
      getRowId: (row) => row.id,
      getCoreRowModel: getCoreRowModel(),
    });
    expect(table.getRowModel().rows[0].id).toBe('first');
    data = [{ id: 'replacement', value: 2 }];
    expect(table.getRowModel().rows[0].id).toBe('replacement');
    expect(table.getRowModel().rows[0].getValue('value')).toBe(2);
  });

  it('keeps controlled visibility live without hiding the required details column', () => {
    let visibility: VisibilityState = {};
    const table = createSolidTable({
      data: [{ value: 1 }],
      columns: [{ accessorKey: 'value' }, { id: 'details', enableHiding: false }],
      state: {
        get columnVisibility() {
          return visibility;
        },
      },
      onColumnVisibilityChange: (update) => {
        visibility = typeof update === 'function' ? update(visibility) : update;
      },
      getCoreRowModel: getCoreRowModel(),
    });
    expect(table.getVisibleLeafColumns().map((column) => column.id)).toEqual(['value', 'details']);
    table.getColumn('value')!.toggleVisibility(false);
    expect(table.getVisibleLeafColumns().map((column) => column.id)).toEqual(['details']);
    table.getColumn('details')!.toggleVisibility(false);
    expect(table.getVisibleLeafColumns().map((column) => column.id)).toEqual(['details']);
    table.getColumn('value')!.toggleVisibility(true);
    expect(table.getVisibleLeafColumns().map((column) => column.id)).toEqual(['value', 'details']);
  });
});
