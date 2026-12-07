import { createComponent, merge, untrack, type Component } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createTable, type RowData, type TableOptions } from '@tanstack/table-core';

export { getCoreRowModel } from '@tanstack/table-core';
export type { ColumnDef, VisibilityState } from '@tanstack/table-core';

// Table 9's published Solid integration still imports Solid 1 runtime APIs.
// The framework-neutral core retains the existing table/column contracts.
export function createSolidTable<T extends RowData>(options: TableOptions<T>) {
  return untrack(() => {
    const table = createTable<T>({
      ...options,
      state: {},
      onStateChange: () => {},
      renderFallbackValue: null,
      mergeOptions: (defaults, next) => merge(defaults, next),
    });
    table.setOptions(() => ({
      ...table.options,
      ...options,
      get state() {
        return { ...table.initialState, ...options.state };
      },
      get data() {
        return options.data;
      },
      onStateChange: () => {},
      renderFallbackValue: null,
    }));
    return table;
  });
}

export function flexRender<T extends object>(
  template: string | ((props: T) => unknown) | undefined,
  props: T,
): JSX.Element {
  return typeof template === 'function'
    ? createComponent(template as Component<T>, props)
    : template;
}
