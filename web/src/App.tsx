import { For, Show, Loading } from 'solid-js';
import { WifiSettings } from './components/wifi-settings';
import { FirmwareUpdate } from './components/firmware-update';
import { StorageFileTree } from './components/storage-file-tree';
import usbIdsLicense from '../../USB-IDS-LICENSE.txt?raw';
import geistLicense from '@fontsource-variable/geist/LICENSE?raw';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from './components/ui/accordion';
import { createHttpController, type Command } from './http';
import { Button } from './components/ui/button';
import { Card, CardContent } from './components/ui/card';
import { Topology, Hid } from './components/topology';
import { Trace } from './components/trace';
import { decodeSetup } from './lib/trace';
import { Toaster } from './components/ui/sonner';
import { Alert } from './components/ui/alert';
import { Flex } from './components/ui/flex';
import { Separator } from './components/ui/separator';
import { Skeleton } from './components/ui/skeleton';
import { Tooltip, TooltipTrigger, TooltipContent } from './components/ui/tooltip';

export default function App() {
  const http = createHttpController();
  const state = http.snapshot;
  const proxySnapshot = () => {
    state();
    return http.proxyStatus();
  };
  const commands: { command: Command; label: string }[] = [
    { command: 'start', label: 'Start' },
    { command: 'stop', label: 'Stop' },
    { command: 'reset', label: 'Reset USB' },
    { command: 'status', label: 'Refresh USB status' },
  ];
  return (
    <main class="mx-auto max-w-360 px-4 py-7 sm:px-8">
      <header class="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Giga USB</h1>
        </div>
        <div class="flex items-center gap-4">
          <span class={http.connected() ? 'transport online' : 'transport'}>
            <i />
            {http.busy() ? 'Connecting' : http.connected() ? 'Connected' : 'Disconnected'}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={(partProps) => (
                <Button
                  {...partProps}
                  loading={http.isLoading()}
                  onClick={() => void http.toggleConnection()}
                />
              )}
            >
              {http.busy() ? 'Cancel connection' : http.connected() ? 'Disconnect' : 'Connect'}
            </TooltipTrigger>
            <TooltipContent>
              Disconnecting leaves the USB host running. Use Stop to turn off USB-A power.
            </TooltipContent>
          </Tooltip>
        </div>
      </header>
      <Card>
        <CardContent class="p-5">
          <Flex class="flex-wrap gap-5">
            <div>
              <h2 class="text-base font-semibold">USB host</h2>
              <p class="mt-2 text-sm text-muted-foreground">
                Connect a USB device to view its activity.
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <For each={commands}>
                {(item) => (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={http.isPending() && http.pendingCommand() === item.command}
                    disabled={
                      !http.connected() ||
                      http.busy() ||
                      http.isPending() ||
                      (http.downloading() && item.command !== 'stop')
                    }
                    onClick={() => void http.command(item.command)}
                  >
                    {item.label}
                  </Button>
                )}
              </For>
            </div>
          </Flex>
          <Separator class="mt-5" />
          <Show when={http.isLoading()}>
            <span class="sr-only" role="status">
              Loading status
            </span>
          </Show>
          <dl
            class="status-grid"
            aria-label="USB host status"
            aria-busy={http.isLoading() ? 'true' : 'false'}
          >
            <div>
              <dt>Peripheral</dt>
              <dd>
                <Loading
                  on={http.readinessKey()}
                  fallback={
                    <Skeleton
                      aria-hidden="true"
                      style={{ height: '20px', width: '144px' }}
                      class="max-w-full rounded"
                    />
                  }
                >
                  {!state().attached && !http.connected()
                    ? 'Connect to view'
                    : state().attached
                      ? `Attached${state().speed ? ` · ${state().speed} speed` : ''}`
                      : 'No device reported'}
                </Loading>
              </dd>
            </div>
            <div>
              <dt>Host</dt>
              <dd>
                <Loading
                  on={http.readinessKey()}
                  fallback={
                    <Skeleton
                      aria-hidden="true"
                      style={{ height: '20px', width: '96px' }}
                      class="max-w-full rounded"
                    />
                  }
                >
                  {state().lifecycle
                    ? state().lifecycle!.charAt(0).toUpperCase() + state().lifecycle!.slice(1)
                    : 'Unknown'}
                </Loading>
              </dd>
            </div>
            <div>
              <dt>Address</dt>
              <dd>
                <Loading
                  on={http.readinessKey()}
                  fallback={
                    <Skeleton
                      aria-hidden="true"
                      style={{ height: '20px', width: '48px' }}
                      class="max-w-full rounded"
                    />
                  }
                >
                  {state().address ?? '—'}
                </Loading>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      <Show when={http.notice().error && http.notice().message}>
        <Alert role="alert" aria-live="off" variant="destructive" class="my-4 text-sm">
          {http.notice().message}
        </Alert>
      </Show>
      <Card class="my-5">
        <CardContent class="p-5">
          <h2 class="text-base font-semibold">Keyboard & mouse proxy</h2>
          <p class="mt-2 text-sm text-muted-foreground">
            Forward supported keyboards and mice to the USB-C computer. Off by default.
          </p>
          <p class="mt-2 text-sm text-muted-foreground">
            Active proxy, not passive capture. Dashboard disconnect does not stop forwarding.
          </p>
          <div class="my-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={
                !http.connected() ||
                http.isPending() ||
                http.downloading() ||
                !http.hostReady() ||
                !http.proxyStatus()?.output_connected ||
                http.proxyStatus()?.enabled ||
                ![http.proxyStatus()?.keyboard, http.proxyStatus()?.mouse].includes('boot') ||
                [http.proxyStatus()?.keyboard, http.proxyStatus()?.mouse].some(
                  (support) => support === 'unsupported' || support === 'ambiguous',
                )
              }
              loading={
                http.isPending() &&
                (() => {
                  const pending = http.pendingCommand();
                  return typeof pending === 'object' && 'proxy_enable' in pending;
                })()
              }
              onClick={() => {
                const proxy = http.proxyStatus();
                if (proxy) void http.command({ proxy_enable: { generation: proxy.generation } });
              }}
            >
              Enable proxy
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!http.connected() || http.isPending()}
              loading={http.isPending() && http.pendingCommand() === 'proxy_disable'}
              onClick={() => void http.command('proxy_disable')}
            >
              Disable proxy
            </Button>
          </div>
          <p class="text-sm text-muted-foreground">Wait for Ready before testing.</p>
          <Loading on={http.readinessKey()} fallback={<p role="status">Loading proxy status…</p>}>
            <Show when={proxySnapshot()} fallback={<p class="mt-3">No proxy status reported</p>}>
              {(proxy) => (
                <dl class="status-grid" aria-label="Proxy status">
                  <div>
                    <dt>Forwarding</dt>
                    <dd>
                      {proxy().enabled
                        ? proxy().ready
                          ? 'Ready'
                          : 'Enabled · not ready'
                        : 'Disabled'}
                    </dd>
                  </div>
                  <div>
                    <dt>USB-C output</dt>
                    <dd>{proxy().output_connected ? 'Available' : 'Disconnected or suspended'}</dd>
                  </div>
                  <div>
                    <dt>Keyboard</dt>
                    <dd>{proxy().keyboard === 'boot' ? 'Supported' : proxy().keyboard}</dd>
                  </div>
                  <div>
                    <dt>Mouse</dt>
                    <dd>{proxy().mouse === 'boot' ? 'Supported' : proxy().mouse}</dd>
                  </div>
                  <div>
                    <dt>Input release</dt>
                    <dd>
                      <Show
                        when={proxy().release !== 'failed'}
                        fallback={
                          <Alert variant="destructive" role="alert">
                            <p>Input release unconfirmed</p>
                            <p>
                              Reset or power-cycle the board to restore USB-C. Reset USB won’t help.
                            </p>
                          </Alert>
                        }
                      >
                        {proxy().release === 'released'
                          ? 'Input release confirmed'
                          : 'Waiting for input release confirmation'}
                      </Show>
                    </dd>
                  </div>
                  <div>
                    <dt>Fault</dt>
                    <dd>{proxy().fault.replaceAll('_', ' ')}</dd>
                  </div>
                  <div>
                    <dt>Faults / rejected reports / LED failures</dt>
                    <dd>
                      {proxy().faults} / {proxy().rejected_reports} / {proxy().led_failures}
                    </dd>
                  </div>
                </dl>
              )}
            </Show>
          </Loading>
        </CardContent>
      </Card>
      <Toaster theme="dark" />
      <section
        aria-label="Trace counters"
        aria-busy={http.isLoading() ? 'true' : 'false'}
        class="my-5 grid grid-cols-2 gap-3 lg:grid-cols-5"
      >
        <For
          each={
            [
              {
                key: 'transfers',
                label: 'Transfers',
              },
              {
                key: 'errors',
                label: 'Errors',
              },
              {
                key: 'dropped',
                label: 'Capture losses',
              },
              {
                key: 'transportDropped',
                label: 'Missing records',
              },
              {
                key: 'queueDropped',
                label: 'Processing losses',
              },
            ] as const
          }
        >
          {(counter) => (
            <Card>
              <CardContent class="p-4">
                <p class="text-xs text-muted-foreground">{counter.label}</p>
                <p class="my-2 font-mono text-2xl tabular-nums">
                  <Loading
                    on={http.readinessKey()}
                    fallback={
                      <Skeleton
                        aria-hidden="true"
                        style={{ height: '32px', width: '80px' }}
                        class="block max-w-full rounded"
                      />
                    }
                  >
                    {state()[counter.key].toLocaleString()}
                  </Loading>
                </p>
              </CardContent>
            </Card>
          )}
        </For>
      </section>
      <Loading on={http.readinessKey()} fallback={<p role="status">Loading device details…</p>}>
        <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
          <Topology state={state()} />
          <Hid state={state()} />
        </div>
      </Loading>
      <Loading
        on={http.readinessKey()}
        fallback={<p role="status">Loading diagnostics and storage…</p>}
      >
        <Show when={state().diagnostic}>
          {(failure) => (
            <Card class="mt-5">
              <CardContent class="p-5">
                <h2>Last failure</h2>
                <p>{failure().code.replaceAll('_', ' ')}</p>
                <Accordion collapsible>
                  <AccordionItem value="failure">
                    <AccordionTrigger>Technical details</AccordionTrigger>
                    <AccordionContent>
                      <p class="text-sm text-muted-foreground">
                        Stage: {failure().stage} · Elapsed: {failure().elapsed_us.toLocaleString()}{' '}
                        µs · Retries: {failure().retries.toLocaleString()}
                      </p>
                      <p>{decodeSetup(failure().setup)}</p>
                      <pre>{JSON.stringify(failure(), null, 2)}</pre>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </CardContent>
            </Card>
          )}
        </Show>
        <Show when={state().storage}>
          {(storage) => (
            <Card class="mt-5">
              <CardContent class="p-5">
                <h2>Storage</h2>
                <p>
                  {storage().vendor} {storage().product} ·{' '}
                  {(storage().blocks * storage().block_size).toLocaleString()} bytes
                </p>
                <p class="text-sm text-muted-foreground">Read-only files</p>
                <Accordion collapsible>
                  <AccordionItem value="storage">
                    <AccordionTrigger>Storage details</AccordionTrigger>
                    <AccordionContent>
                      <p>
                        FAT32 root only · up to 32 entries · files up to 64 KiB · no subfolders or
                        writes.
                      </p>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
                <Button
                  loading={http.isPending() && http.pendingCommand() === 'storage_list'}
                  disabled={
                    !storage().fat32 ||
                    !http.connected() ||
                    !state().attached ||
                    http.downloading() ||
                    http.isPending()
                  }
                  onClick={() => {
                    void http.command('storage_list');
                  }}
                >
                  List files
                </Button>
                <Show when={state().storageError}>
                  <Alert variant="destructive" role="alert" class="my-3 text-sm">
                    {state().storageError}
                  </Alert>
                </Show>
                <Show when={storage().fat32}>
                  <StorageFileTree
                    files={state().files}
                    disabled={
                      !state().attached ||
                      !http.connected() ||
                      http.downloading() ||
                      http.isPending()
                    }
                    downloadingFile={http.downloading() ? (http.downloadingFile() ?? null) : null}
                    onDownload={http.download}
                  />
                </Show>
              </CardContent>
            </Card>
          )}
        </Show>
      </Loading>
      <Loading on={http.readinessKey()} fallback={<p role="status">Loading USB trace…</p>}>
        <Trace
          records={state().history}
          filteredRecords={http.filteredRecords()}
          filtersActive={http.traceFilters().active}
          setTraceFilters={http.setTraceFilters}
          traceLoading={http.traceLoading()}
          traceDropped={http.traceDropped()}
          connected={http.connected()}
          traceError={http.traceError()}
          retryTrace={http.retryTrace}
          transportDropped={state().transportDropped}
          hostDropped={state().dropped}
          paused={http.paused()}
          togglePaused={http.togglePaused}
          clear={http.clear}
          exportTrace={http.exportTrace}
        />
      </Loading>
      <section aria-label="Board settings" class="mt-6 space-y-3">
        <WifiSettings connected={http.connected} sessionAbortSignal={http.sessionAbortSignal} />
        <FirmwareUpdate connected={http.connected} sessionAbortSignal={http.sessionAbortSignal} />
      </section>
      <details class="mt-6 text-sm text-muted-foreground">
        <summary class="cursor-pointer rounded focus-visible:outline-2">
          USB ID database notices
        </summary>
        <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap">{usbIdsLicense}</pre>
      </details>
      <details class="mt-3 text-sm text-muted-foreground">
        <summary class="cursor-pointer rounded focus-visible:outline-2">Font license</summary>
        <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap">{geistLicense}</pre>
      </details>
    </main>
  );
}
