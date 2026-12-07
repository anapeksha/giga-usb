import { createEffect, createSignal, onCleanup, onSettled, untrack } from 'solid-js';
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualizerOptions,
} from '@tanstack/virtual-core';

// The published Solid adapter still targets Solid 1. Keep DOM observation and
// measurement in virtual-core; this boundary only publishes its invalidations.
export function createVirtualizer<TScroll extends Element, TItem extends Element>(
  options: Omit<
    VirtualizerOptions<TScroll, TItem>,
    'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
  >,
) {
  const [revision, setRevision] = createSignal(0);
  const resolveOptions = () => {
    const scrollElement = options.getScrollElement();
    return {
      ...options,
      getScrollElement: () => scrollElement,
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
      onChange: (instance: Virtualizer<TScroll, TItem>, sync: boolean) => {
        setRevision((value) => value + 1);
        untrack(() => options.onChange?.(instance, sync));
      },
    };
  };
  const instance = untrack(() => new Virtualizer<TScroll, TItem>(resolveOptions()));
  onSettled(() => {
    const cleanup = instance._didMount();
    instance._willUpdate();
    return cleanup;
  });
  createEffect(resolveOptions, (next) => {
    instance.setOptions(next);
    instance._willUpdate();
    setRevision((value) => value + 1);
  });
  onCleanup(() => instance.measureElement(null));
  return new Proxy(instance, {
    get(target, property) {
      if (property === 'getVirtualItems' || property === 'getTotalSize') {
        return () => {
          revision();
          return property === 'getVirtualItems' ? target.getVirtualItems() : target.getTotalSize();
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
