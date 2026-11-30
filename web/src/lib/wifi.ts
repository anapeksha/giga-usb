export interface WifiStatus {
  mode: 'setup' | 'station' | 'connecting' | 'error';
  ssid: string | null;
  ip: string | null;
  saved: boolean;
  busy: boolean;
  operation: number;
  message: string;
  storage_ready: boolean;
}
const bytes = (value: string) => new TextEncoder().encode(value).length;
export function validIpv4(value: string): boolean {
  return (
    /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(value) &&
    value.split('.').every((part) => Number(part) <= 255)
  );
}
export function credentialError(ssid: string, password: string): string {
  if (!ssid.length || bytes(ssid) > 32) return 'Network name must be 1–32 UTF-8 bytes.';
  if (
    password &&
    (password.length < 8 ||
      password.length > 63 ||
      Array.from(password).some((character) => character.charCodeAt(0) > 127))
  )
    return 'Password must be empty for an open network, or 8–63 ASCII characters.';
  return '';
}
export function validWifiStatus(value: unknown): value is WifiStatus {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  const fields = ['mode', 'ssid', 'ip', 'saved', 'busy', 'operation', 'message', 'storage_ready'];
  return (
    Object.keys(s).length === fields.length &&
    fields.every((key) => Object.hasOwn(s, key)) &&
    ['setup', 'station', 'connecting', 'error'].includes(s.mode as string) &&
    (s.ssid === null || (typeof s.ssid === 'string' && bytes(s.ssid) <= 32)) &&
    (s.ip === null || (typeof s.ip === 'string' && validIpv4(s.ip))) &&
    typeof s.saved === 'boolean' &&
    typeof s.busy === 'boolean' &&
    typeof s.storage_ready === 'boolean' &&
    Number.isInteger(s.operation) &&
    (s.operation as number) >= 0 &&
    (s.operation as number) <= 0xffffffff &&
    typeof s.message === 'string' &&
    bytes(s.message) <= 512
  );
}

export async function wifiRequest(
  action: 'status' | 'connect' | 'forget',
  signal: AbortSignal,
  credentials?: { ssid: string; password: string },
  request: typeof fetch = fetch,
  timeoutMs = 8000,
): Promise<WifiStatus> {
  signal.throwIfAborted();
  if (action === 'connect') {
    const error = credentials
      ? credentialError(credentials.ssid, credentials.password)
      : 'Missing credentials.';
    if (error) throw new Error(error);
  }
  const controller = new AbortController();
  let rejectAbort!: (reason: unknown) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const stop = (reason: unknown) => {
    controller.abort(reason);
    rejectAbort(reason);
  };
  const abort = () => stop(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => stop(new Error('Wi-Fi request timed out.')), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    return await Promise.race([
      cancelled,
      (async () => {
        const response = await request(`/api/wifi/${action}`, {
          method: action === 'status' ? 'GET' : 'POST',
          cache: 'no-store',
          signal: controller.signal,
          ...(action === 'status'
            ? {}
            : {
                headers: { 'Content-Type': 'application/json', 'X-GigaUSB-Wifi': '1' },
                body: action === 'connect' ? JSON.stringify(credentials) : '',
              }),
        });
        if (controller.signal.aborted) {
          void response.body?.cancel();
          controller.signal.throwIfAborted();
        }
        if (response.status !== (action === 'status' ? 200 : 202)) {
          void response.body?.cancel();
          throw new Error(`Wi-Fi request rejected: HTTP ${response.status}.`);
        }
        if (Number(response.headers.get('Content-Length')) > 768) {
          void response.body?.cancel();
          throw new Error('Wi-Fi response too large.');
        }
        reader = response.body?.getReader();
        if (!reader) throw new Error('Missing Wi-Fi response.');
        const chunks: Uint8Array[] = [];
        let length = 0;
        while (true) {
          const { value, done } = await reader.read();
          controller.signal.throwIfAborted();
          if (done) break;
          length += value.length;
          if (length > 768) throw new Error('Wi-Fi response too large.');
          chunks.push(value);
        }
        const body = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.length;
        }
        const status: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        if (!validWifiStatus(status)) throw new Error('Invalid Wi-Fi status.');
        return status;
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  }
}
