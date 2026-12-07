// Inline SVG icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import { type ComponentProps } from '@solidjs/web';
import {
  Menu as SdkMenu,
  MenuTrigger as SdkMenuTrigger,
  MenuContent as SdkMenuContent,
  MenuGroup as SdkMenuGroup,
  MenuGroupLabel as SdkMenuGroupLabel,
  MenuItem as SdkMenuItem,
  MenuSub as SdkMenuSub,
  MenuSubTrigger as SdkMenuSubTrigger,
  MenuSubContent as SdkMenuSubContent,
  MenuCheckboxItem as SdkMenuCheckboxItem,
  MenuItemIndicator as SdkMenuItemIndicator,
  MenuRadioGroup as SdkMenuRadioGroup,
  MenuRadioItem as SdkMenuRadioItem,
  MenuSeparator as SdkMenuSeparator,
} from '@ui-sdk/solid/menu';
import { createUniqueId, merge, omit } from 'solid-js';

import { cn } from '~/lib/utils';
type DropdownMenuProps = ComponentProps<typeof SdkMenu>;
const DropdownMenu = (props: DropdownMenuProps) => <SdkMenu {...props} />;
type DropdownMenuTriggerProps = Omit<ComponentProps<typeof SdkMenuTrigger>, 'class'> & {
  class?: string;
};
const DropdownMenuTrigger = (props: DropdownMenuTriggerProps) => (
  <SdkMenuTrigger {...props} class={props.class} />
);
type DropdownMenuContentProps = Omit<ComponentProps<typeof SdkMenuContent>, 'class'> & {
  class?: string;
};
const DropdownMenuContent = (props: DropdownMenuContentProps) => (
  <>
    <SdkMenuContent
      {...props}
      class={cn(
        'min-w-32 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 z-50 max-h-(--available-height) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none data-closed:overflow-hidden',
        props.class,
      )}
    />
  </>
);
type DropdownMenuGroupProps = Omit<ComponentProps<typeof SdkMenuGroup>, 'class'> & {
  class?: string;
};
const DropdownMenuGroup = (props: DropdownMenuGroupProps) => (
  <SdkMenuGroup {...props} class={props.class} />
);
type DropdownMenuLabelProps = (Omit<ComponentProps<typeof SdkMenuGroupLabel>, 'class'> & {
  class?: string;
}) & {
  inset?: boolean;
};
const DropdownMenuLabel = (props: DropdownMenuLabelProps) => {
  const others = omit(props, 'class', 'inset');
  return (
    <SdkMenuGroupLabel
      data-inset={props.inset}
      class={cn(
        'px-1.5 py-1 text-xs font-medium text-muted-foreground data-inset:pl-7 data-inset:pl-8',
        props.class,
      )}
      {...others}
    />
  );
};
type DropdownMenuItemProps = (Omit<ComponentProps<typeof SdkMenuItem>, 'class'> & {
  class?: string;
}) & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
};
const DropdownMenuItem = (rawProps: DropdownMenuItemProps) => {
  const local = merge(
    { variant: 'default' } as DropdownMenuItemProps,
    rawProps,
  ) as DropdownMenuItemProps;
  const others = omit(rawProps, 'class', 'inset', 'variant');
  return (
    <SdkMenuItem
      data-inset={local.inset}
      data-variant={local.variant}
      class={cn(
        "gap-1.5 rounded-md px-1.5 py-1 text-sm focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive group/dropdown-menu-item relative flex cursor-default items-center outline-hidden select-none data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        local.class,
      )}
      {...others}
    />
  );
};
type DropdownMenuSubProps = ComponentProps<typeof SdkMenuSub>;
const DropdownMenuSub = (props: DropdownMenuSubProps) => <SdkMenuSub {...props} />;
type DropdownMenuSubTriggerProps = (Omit<ComponentProps<typeof SdkMenuSubTrigger>, 'class'> & {
  class?: string;
}) & {
  inset?: boolean;
};
const DropdownMenuSubTrigger = (props: DropdownMenuSubTriggerProps) => {
  const others = omit(props, 'class', 'inset', 'children');
  return (
    <SdkMenuSubTrigger
      data-inset={props.inset}
      class={cn(
        "gap-1.5 rounded-md px-1.5 py-1 text-sm focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-open:bg-accent data-open:text-accent-foreground [&_svg:not([class*='size-'])]:size-4 flex cursor-default items-center outline-hidden select-none data-inset:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        props.class,
      )}
      {...others}
    >
      {props.children}
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="ml-auto"
      >
        <path d="m9 18 6-6-6-6" />
      </svg>
    </SdkMenuSubTrigger>
  );
};
type DropdownMenuSubContentProps = Omit<ComponentProps<typeof SdkMenuSubContent>, 'class'> & {
  class?: string;
};
const DropdownMenuSubContent = (props: DropdownMenuSubContentProps) => (
  <>
    <SdkMenuSubContent
      {...props}
      class={cn(
        'min-w-[96px] rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 z-50 max-h-(--available-height) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none data-closed:overflow-hidden',
        props.class,
      )}
    />
  </>
);
type DropdownMenuCheckboxItemProps = Omit<
  Omit<ComponentProps<typeof SdkMenuCheckboxItem>, 'value'> & {
    value?: string;
  },
  'class'
> & {
  class?: string;
};
const DropdownMenuCheckboxItem = (props: DropdownMenuCheckboxItemProps) => {
  const others = omit(props, 'class', 'children', 'value');
  const value = createUniqueId();
  return (
    <SdkMenuCheckboxItem
      value={props.value ?? value}
      class={cn(
        "gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 relative flex cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        props.class,
      )}
      {...others}
    >
      <span class="absolute right-2 flex items-center justify-center pointer-events-none">
        <SdkMenuItemIndicator>
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </SdkMenuItemIndicator>
      </span>
      {props.children}
    </SdkMenuCheckboxItem>
  );
};
type DropdownMenuRadioGroupProps = Omit<ComponentProps<typeof SdkMenuRadioGroup>, 'class'> & {
  class?: string;
};
const DropdownMenuRadioGroup = (props: DropdownMenuRadioGroupProps) => (
  <SdkMenuRadioGroup {...props} class={props.class} />
);
type DropdownMenuRadioItemProps = Omit<ComponentProps<typeof SdkMenuRadioItem>, 'class'> & {
  class?: string;
};
const DropdownMenuRadioItem = (props: DropdownMenuRadioItemProps) => {
  const others = omit(props, 'class', 'children');
  return (
    <SdkMenuRadioItem
      class={cn(
        "gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 relative flex cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        props.class,
      )}
      {...others}
    >
      <span class="absolute right-2 flex items-center justify-center pointer-events-none">
        <SdkMenuItemIndicator>
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </SdkMenuItemIndicator>
      </span>
      {props.children}
    </SdkMenuRadioItem>
  );
};
type DropdownMenuSeparatorProps = Omit<ComponentProps<typeof SdkMenuSeparator>, 'class'> & {
  class?: string;
};
const DropdownMenuSeparator = (props: DropdownMenuSeparatorProps) => (
  <SdkMenuSeparator {...props} class={cn('-mx-1 my-1 h-px bg-border', props.class)} />
);
type DropdownMenuShortcutProps = ComponentProps<'span'>;
const DropdownMenuShortcut = (props: DropdownMenuShortcutProps) => (
  <span
    {...props}
    class={cn(
      'ml-auto text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground',
      props.class,
    )}
  />
);
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
