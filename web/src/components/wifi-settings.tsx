import { useMutation } from '@tanstack/solid-query';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Button } from './ui/button';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { credentialError, wifiRequest, type WifiStatus } from '../lib/wifi';

export function WifiSettings(props: {
  connected: () => boolean;
  sessionAbortSignal: () => AbortSignal | undefined;
}) {
  const [ssid, setSsid] = createSignal('');
  const [password, setPassword] = createSignal('');
  const [status, setStatus] = createSignal<WifiStatus>();
  const [notice, setNotice] = createSignal('');
  const [confirmForget, setConfirmForget] = createSignal(false);
  let epoch = 0;
  let current: AbortController | undefined;
  createEffect(
    () => [props.connected(), props.sessionAbortSignal()] as const,
    () => {
      epoch++;
      current?.abort();
      setPassword('');
      setStatus(undefined);
      setNotice('');
      setConfirmForget(false);
    },
  );
  onCleanup(() => {
    epoch++;
    current?.abort();
  });
  const operation = useMutation(() => ({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: async (action: 'status' | 'connect' | 'forget') => {
      const session = props.sessionAbortSignal();
      if (!props.connected() || !session || session.aborted) return;
      const generation = epoch;
      const controller = new AbortController();
      current = controller;
      const abort = () => controller.abort(session.reason);
      session.addEventListener('abort', abort, { once: true });
      const isCurrent = () =>
        generation === epoch && !session.aborted && !controller.signal.aborted;
      setNotice('');
      setConfirmForget(false);
      try {
        let result: WifiStatus;
        if (action === 'connect') {
          const error = credentialError(ssid(), password());
          if (error) {
            setNotice(error);
            return;
          }
          const pending = wifiRequest(action, controller.signal, {
            ssid: ssid(),
            password: password(),
          });
          setPassword('');
          result = await pending;
        } else result = await wifiRequest(action, controller.signal);
        if (!isCurrent()) return;
        setStatus(result);
        setNotice(
          action === 'status' ? '' : 'Connection change requested. Reconnect and check status.',
        );
      } catch {
        if (isCurrent())
          setNotice(
            action === 'status'
              ? 'Could not read Wi-Fi status. Reconnect and check status.'
              : 'Request outcome unknown. It may still run on the board; reconnect and check status.',
          );
      } finally {
        session.removeEventListener('abort', abort);
        if (current === controller) current = undefined;
      }
    },
  }));
  const disabled = () => !props.connected() || operation.isPending;
  return (
    <Accordion collapsible class="rounded-lg border px-4">
      <AccordionItem value="wifi" class="border-0">
        <AccordionTrigger>Wi-Fi</AccordionTrigger>
        <AccordionContent>
          <p class="my-3 text-sm text-muted-foreground">
            Network changes disconnect this dashboard. Rejoin GigaUSB on failure, or find the
            assigned IP through USB diagnostics or your router and open it.
          </p>
          <p class="my-3 text-sm text-muted-foreground">
            Use a trusted network. Credentials are stored on the board, not encrypted.
          </p>
          <div class="grid max-w-md gap-3">
            <Field>
              <FieldLabel for="wifi-ssid">Network name (SSID)</FieldLabel>
              <Input
                id="wifi-ssid"
                value={ssid()}
                onValueChange={setSsid}
                disabled={disabled()}
                autocomplete="off"
                spellcheck={false}
              />
            </Field>
            <Field>
              <FieldLabel for="wifi-password">Wi-Fi password</FieldLabel>
              <Input
                id="wifi-password"
                value={password()}
                onValueChange={setPassword}
                disabled={disabled()}
                type="password"
                autocomplete="off"
              />
            </Field>
            <p class="text-sm text-muted-foreground">
              Leave the password empty for an open network.
            </p>
          </div>
          <div class="mt-3 flex flex-wrap gap-3">
            <Button disabled={disabled()} onClick={() => operation.mutate('status')}>
              Check Wi-Fi status
            </Button>
            <Button
              disabled={disabled() || status()?.busy}
              onClick={() => operation.mutate('connect')}
            >
              Save and connect
            </Button>
            <Button disabled={disabled() || status()?.busy} onClick={() => setConfirmForget(true)}>
              Forget network
            </Button>
          </div>
          <Show when={confirmForget()}>
            <div class="mt-3 flex flex-wrap items-center gap-3">
              <p>Forget the saved network? This is not secure erasure.</p>
              <Button disabled={disabled()} onClick={() => operation.mutate('forget')}>
                Confirm forget
              </Button>
              <Button onClick={() => setConfirmForget(false)}>Keep network</Button>
            </div>
          </Show>
          <Show when={operation.isPending && operation.variables === 'status'}>
            <p role="status" class="mt-3 text-sm">
              Reading Wi-Fi status…
            </p>
          </Show>
          <Show when={status()}>
            {(s) => (
              <div class="mt-3 break-words text-sm">
                <p>Mode: {s().mode}</p>
                <p>Current network: {s().ssid ?? 'None'}</p>
                <p>Saved network: {s().saved ? 'Yes' : 'No'}</p>
                <p>Credential storage: {s().storage_ready ? 'Ready' : 'Recovery required'}</p>
                <p>{s().busy ? 'Board is busy.' : 'Board is idle.'}</p>
                <Show when={s().ip}>
                  {(ip) => (
                    <p>
                      Assigned IP:{' '}
                      <a class="underline" href={`http://${ip()}/`}>
                        {ip()}
                      </a>
                    </p>
                  )}
                </Show>
                <p>{s().message}</p>
              </div>
            )}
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
