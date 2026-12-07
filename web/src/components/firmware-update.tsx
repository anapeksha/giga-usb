import { useMutation } from '@tanstack/solid-query';
import { createSignal, onCleanup, Show } from 'solid-js';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Progress } from './ui/progress';
import { createUpdateClient, type UpdateStatus } from '../lib/ota-update';

export function FirmwareUpdate(props: {
  connected: () => boolean;
  sessionAbortSignal: () => AbortSignal | undefined;
}) {
  const [status, setStatus] = createSignal<UpdateStatus>();
  const [file, setFile] = createSignal<File>();
  const [notice, setNotice] = createSignal('');
  const [installing, setInstalling] = createSignal(false);
  const client = createUpdateClient(setStatus);
  let current: AbortController | undefined;
  let disposed = false;
  const operation = useMutation(() => ({
    networkMode: 'always',
    retry: false,
    mutationFn: async (action: 'status' | 'upload' | 'install' | 'cancel') => {
      const session = props.sessionAbortSignal();
      if (!session || session.aborted) throw new Error('Connect to GigaUSB first.');
      const controller = new AbortController();
      current = controller;
      const abort = () => controller.abort(session.reason);
      session.addEventListener('abort', abort, { once: true });
      setNotice('');
      try {
        if (action === 'status') await client.status(controller.signal);
        if (action === 'upload') {
          await client.upload(file()!, controller.signal);
          setNotice('Board verified the update. Ready to install.');
        }
        if (action === 'install') {
          setInstalling(true);
          await client.install(controller.signal);
          setNotice('New build confirmed.');
        }
        if (action === 'cancel') {
          await client.cancel(controller.signal);
          setNotice('Board confirmed cancellation.');
        }
      } finally {
        session.removeEventListener('abort', abort);
        if (current === controller) current = undefined;
        setInstalling(false);
      }
    },
    onError: (error: unknown) =>
      setNotice(
        `${error instanceof Error ? error.message : String(error)} Staged work may remain; reconnect and check status. An armed update continues on the board.`,
      ),
  }));
  const disabled = () => !props.connected() || operation.isPending;
  const canInstall = () => {
    const current = status();
    return current !== undefined && client.canInstall(current);
  };
  const run = (action: 'status' | 'upload' | 'install' | 'cancel') => {
    void operation.mutate(action).catch(() => undefined);
  };
  onCleanup(() => {
    disposed = true;
    current?.abort();
  });
  return (
    <Accordion collapsible class="rounded-lg border px-4">
      <AccordionItem value="firmware-update" class="border-0">
        <AccordionTrigger>Firmware update</AccordionTrigger>
        <AccordionContent>
          <p class="my-3 text-sm text-muted-foreground">
            Upload a signed OTA file. USB host and forwarding stop during update.
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <Button disabled={disabled()} onClick={() => run('status')}>
              Check status
            </Button>
            <label class="grid w-full max-w-sm gap-2 text-sm">
              OTA file{' '}
              <Input
                type="file"
                accept=".bin"
                disabled={disabled()}
                onChange={(event) => {
                  setFile(event.currentTarget.files?.[0]);
                  setNotice('');
                }}
              />
            </label>
            <Button disabled={disabled() || !file()} onClick={() => run('upload')}>
              Start upload
            </Button>
            <Button disabled={disabled() || !canInstall()} onClick={() => run('install')}>
              Install and restart
            </Button>
            <Button
              disabled={
                !props.connected() ||
                installing() ||
                status()?.token == null ||
                ['committing', 'armed', 'cancelled'].includes(status()?.phase ?? '')
              }
              onClick={() => {
                const session = props.sessionAbortSignal();
                current?.abort(
                  new Error('Upload requests stopped; cancellation not yet confirmed.'),
                );
                // Finish the interrupted mutation before issuing the explicit cancel request.
                void (async () => {
                  for (
                    let turn = 0;
                    operation.isPending && !disposed && !session?.aborted && turn < 800;
                    turn++
                  )
                    await new Promise((resolve) => setTimeout(resolve, 10));
                  if (
                    !disposed &&
                    session &&
                    !session.aborted &&
                    props.sessionAbortSignal() === session &&
                    !operation.isPending &&
                    props.connected()
                  )
                    run('cancel');
                })();
              }}
            >
              Cancel update
            </Button>
          </div>
          <Show when={operation.isPending && operation.variables === 'status'}>
            <p role="status" class="mt-3 text-sm">
              Reading update status…
            </p>
          </Show>
          <Show when={status()}>
            {(s) => (
              <div class="mt-3 text-sm">
                <p>Current build: {s().build_id}</p>
                <p>
                  Status: {s().phase}
                  {s().confirmed ? ' · boot confirmed' : ' · boot not confirmed'}
                </p>
                <p>
                  Progress: {s().offset} / {s().total} bytes
                </p>
                <Show when={s().total > 0}>
                  <Progress
                    aria-label="Update progress"
                    value={s().offset}
                    maxValue={s().total}
                    class="my-2 max-w-md"
                  />
                </Show>
                <p>{s().message}</p>
              </div>
            )}
          </Show>
          <Show when={!operation.isPending && status()?.phase === 'ready' && !canInstall()}>
            <p role="status" class="mt-3 text-sm">
              Update staged by another session. Cancel and upload again to install here.
            </p>
          </Show>
          <Show when={notice()}>
            <p role="status" class="mt-3 text-sm">
              {notice()}
            </p>
          </Show>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
