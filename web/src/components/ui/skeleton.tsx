import type { ValidComponent } from '@solidjs/web';
import { omit } from 'solid-js';

import type { PolymorphicProps } from '@kobalte/core/polymorphic';
import * as SkeletonPrimitive from '@kobalte/core/skeleton';

import { cn } from '~/lib/utils';

type SkeletonRootProps<T extends ValidComponent = 'div'> =
  SkeletonPrimitive.SkeletonRootProps<T> & { class?: string | undefined };

const Skeleton = <T extends ValidComponent = 'div'>(
  props: PolymorphicProps<T, SkeletonRootProps<T>>,
) => {
  const local = props as SkeletonRootProps;
  const others = omit(local, 'class');
  return (
    <SkeletonPrimitive.Root
      class={cn(
        "bg-primary/10 data-[animate='true']:animate-pulse motion-reduce:animate-none forced-colors:border forced-colors:border-[GrayText]",
        local.class,
      )}
      {...others}
    />
  );
};

export { Skeleton };
