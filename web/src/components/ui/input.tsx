import type { ComponentProps } from '@solidjs/web';
import { omit } from 'solid-js';

import { cn } from '~/lib/utils';

export function Input(props: ComponentProps<'input'>) {
  const others = omit(props, 'class');
  return (
    <input
      {...others}
      class={cn(
        'flex h-10 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
        props.class,
      )}
    />
  );
}
