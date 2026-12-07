import { type ComponentProps } from '@solidjs/web';
import {
  Progress as SdkProgress,
  ProgressTrack as SdkProgressTrack,
  ProgressIndicator as SdkProgressIndicator,
  ProgressLabel as SdkProgressLabel,
  ProgressValue as SdkProgressValue,
} from '@ui-sdk/solid/progress';
import { omit } from 'solid-js';

import { cn } from '~/lib/utils';
type ProgressProps = Omit<ComponentProps<typeof SdkProgress>, 'class'> & {
  class?: string;
};
const Progress = (props: ProgressProps) => {
  const others = omit(props, 'class', 'children');
  return (
    <SdkProgress class={cn('w-full', props.class)} {...others}>
      {props.children}
      <SdkProgressTrack class="relative h-1 overflow-hidden rounded-full bg-muted">
        <SdkProgressIndicator class="h-full w-(--progress-value) bg-primary transition-[width] motion-reduce:transition-none" />
      </SdkProgressTrack>
    </SdkProgress>
  );
};
type ProgressLabelProps = Omit<ComponentProps<typeof SdkProgressLabel>, 'class'> & {
  class?: string;
};
const ProgressLabel = (props: ProgressLabelProps) => (
  <SdkProgressLabel {...props} class={cn('text-sm font-medium', props.class)} />
);
type ProgressValueProps = Omit<ComponentProps<typeof SdkProgressValue>, 'class'> & {
  class?: string;
};
const ProgressValue = (props: ProgressValueProps) => (
  <SdkProgressValue
    {...props}
    class={cn('ml-auto text-sm text-muted-foreground tabular-nums', props.class)}
  />
);
export {
  Progress,
  ProgressLabel,
  ProgressValue,
  type ProgressLabelProps,
  type ProgressProps,
  type ProgressValueProps,
};
