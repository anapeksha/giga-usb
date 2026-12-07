import type { ComponentProps } from '@solidjs/web';
import { omit } from 'solid-js';
import * as ProgressPrimitive from '@kobalte/core/progress';

import { cn } from '~/lib/utils';

export function Progress(props: ComponentProps<typeof ProgressPrimitive.Root>) {
  const others = omit(props, 'class', 'children');
  return (
    <ProgressPrimitive.Root {...others} class={cn('w-full', props.class)}>
      {props.children}
      <ProgressPrimitive.Track class="relative h-2 w-full overflow-hidden rounded-full bg-muted">
        <ProgressPrimitive.Fill class="h-full w-(--kb-progress-fill-width) bg-primary transition-[width] motion-reduce:transition-none" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}
