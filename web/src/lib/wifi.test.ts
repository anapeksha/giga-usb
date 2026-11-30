import { describe, expect, it, vi } from 'vitest';
import { credentialError, validIpv4, validWifiStatus, wifiRequest } from './wifi';

const status = {
  mode: 'setup',
  ssid: null,
  ip: '192.168.4.1',
  saved: false,
  busy: false,
  operation: 0,
  message: 'ready',
  storage_ready: true,
};
const signal = () => new AbortController().signal;

describe('Wi-Fi contracts', () => {
  it('matches credential byte bounds without trimming or forbidding ASCII controls', () => {
    for (const ssid of [' ', 'é'.repeat(16), 'a'.repeat(32)])
      for (const password of ['', 'a'.repeat(8), 'a'.repeat(63), '\0'.repeat(8)])
        expect(credentialError(ssid, password)).toBe('');
    for (const ssid of ['', 'é'.repeat(17), 'a'.repeat(33)])
      expect(credentialError(ssid, '')).not.toBe('');
    for (const password of ['short', 'a'.repeat(64), 'abcdefghé'])
      expect(credentialError('network', password)).not.toBe('');
  });
  it('accepts all modes and rejects invalid, missing and extra fields', () => {
    for (const mode of ['setup', 'station', 'connecting', 'error'])
      expect(validWifiStatus({ ...status, mode })).toBe(true);
    for (const patch of [
      { mode: 'unknown' },
      { ssid: 'é'.repeat(17) },
      { ip: 'javascript:alert(1)' },
      { ip: '256.1.1.1' },
      { saved: 1 },
      { busy: null },
      { operation: -1 },
      { operation: 0x100000000 },
      { operation: 1.5 },
      { message: 'a'.repeat(513) },
      { storage_ready: undefined },
      { password: 'secret' },
    ])
      expect(validWifiStatus({ ...status, ...patch })).toBe(false);
    expect(validWifiStatus(null)).toBe(false);
    expect(validWifiStatus({})).toBe(false);
    expect(validWifiStatus({ ...status, operation: 0xffffffff, ip: null })).toBe(true);
  });
  it('allows only canonical IPv4 links', () => {
    for (const ip of ['0.0.0.0', '255.255.255.255', '10.0.0.2']) expect(validIpv4(ip)).toBe(true);
    for (const ip of ['127.1', '01.2.3.4', '1.2.3.4/path', '1.2.3.4:80', '1.2.3.999'])
      expect(validIpv4(ip)).toBe(false);
  });
});
describe('bounded Wi-Fi requests', () => {
  it('reads status and submits exact connect/empty forget bodies with intent headers', async () => {
    const request = vi.fn<typeof fetch>(async (_, init) =>
      Response.json(status, { status: init?.method === 'POST' ? 202 : 200 }),
    );
    expect(await wifiRequest('status', signal(), undefined, request)).toEqual(status);
    await wifiRequest('connect', signal(), { ssid: ' spaces ', password: '' }, request);
    await wifiRequest('forget', signal(), undefined, request);
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: '{"ssid":" spaces ","password":""}',
      headers: { 'Content-Type': 'application/json', 'X-GigaUSB-Wifi': '1' },
    });
    expect(request.mock.calls[2]?.[1]?.body).toBe('');
    expect(request.mock.calls[0]?.[1]).not.toHaveProperty('body');
  });
  it.each([200, 204, 409, 503])('rejects mutation HTTP %s and never retries', async (code) => {
    const request = vi.fn<typeof fetch>(async () => new Response(null, { status: code }));
    await expect(wifiRequest('forget', signal(), undefined, request)).rejects.toThrow('HTTP');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('rejects status 202, malformed JSON and invalid contracts', async () => {
    for (const response of [
      Response.json(status, { status: 202 }),
      new Response('{'),
      Response.json({ ...status, password: 'unexpected' }),
    ])
      await expect(
        wifiRequest('status', signal(), undefined, async () => response),
      ).rejects.toThrow();
  });
  it('rejects oversized declared and streamed bodies', async () => {
    for (const response of [
      new Response('x', { headers: { 'Content-Length': '769' } }),
      new Response('x'.repeat(769)),
    ])
      await expect(
        wifiRequest('status', signal(), undefined, async () => response),
      ).rejects.toThrow('too large');
  });
  it('does not submit invalid credentials or pre-aborted requests', async () => {
    const request = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort();
    await expect(wifiRequest('forget', controller.signal, undefined, request)).rejects.toThrow();
    await expect(
      wifiRequest('connect', signal(), { ssid: '', password: '' }, request),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('bounds stalled headers even when the transport ignores abort', async () => {
    await expect(
      wifiRequest('status', signal(), undefined, () => new Promise(() => {}), 10),
    ).rejects.toThrow('timed out');
  });
  it('bounds stalled bodies and cancels the reader', async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    await expect(
      wifiRequest('status', signal(), undefined, async () => response, 10),
    ).rejects.toThrow('timed out');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('cancels body reads without retrying a POST', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const request = vi.fn<typeof fetch>(
      async () => new Response(new ReadableStream({ cancel }), { status: 202 }),
    );
    const pending = wifiRequest('forget', controller.signal, undefined, request);
    await Promise.resolve();
    controller.abort(new Error('Disconnected'));
    await expect(pending).rejects.toThrow('Disconnected');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('never retries a lost POST response', async () => {
    const request = vi.fn<typeof fetch>(async () => {
      throw new TypeError('network');
    });
    await expect(wifiRequest('forget', signal(), undefined, request)).rejects.toThrow('network');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
