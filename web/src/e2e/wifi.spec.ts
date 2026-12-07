import { test, expect } from './fixtures';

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

test('Wi-Fi stays idle until explicit actions and renders literal status with a safe link', async ({
  page,
  appURL,
}) => {
  const requests: string[] = [];
  await page.route('**/api/wifi/**', async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      json: {
        ...status,
        mode: 'station',
        ssid: '<b>network</b>',
        saved: true,
        ip: '10.0.0.12',
        message: '<script>not executable</script>',
      },
    });
  });
  await page.goto(appURL);
  await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible();
  await expect(page.getByLabel('Wi-Fi password', { exact: true })).toBeHidden();
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByRole('button', { name: 'Refresh USB status' }).click();
  await page.waitForTimeout(300);
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: 'Check Wi-Fi status' }).click();
  await expect(page.getByText('Current network: <b>network</b>', { exact: true })).toBeVisible();
  await expect(page.getByText('<script>not executable</script>', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '10.0.0.12' })).toHaveAttribute(
    'href',
    'http://10.0.0.12/',
  );
  expect(requests).toHaveLength(1);
});

test('connect clears password immediately, preserves SSID, and treats 202 only as admission', async ({
  page,
  appURL,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const posts: string[] = [];
  await page.route('**/api/wifi/**', async (route) => {
    const request = route.request();
    posts.push(request.url());
    expect(request.method()).toBe('POST');
    expect(request.postDataJSON()).toEqual({ ssid: ' spaces ', password: 'test-password' });
    expect(request.headers()['x-gigausb-wifi']).toBe('1');
    expect(request.headers()['content-type']).toBe('application/json');
    expect(request.headers()['origin']).toBe(new URL(appURL).origin);
    await held;
    await route.fulfill({ status: 202, json: { ...status, busy: true, operation: 1 } });
  });
  await page.goto(appURL);
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByLabel('Network name (SSID)').fill(' spaces ');
  await page.getByLabel('Wi-Fi password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(page.getByLabel('Wi-Fi password', { exact: true })).toHaveValue('');
  release();
  await expect(
    page.getByText('Connection change requested. Reconnect and check status.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Saved network: No', { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(1);
});

test('validates byte limits and confirms forget before sending an empty body', async ({
  page,
  appURL,
}) => {
  let posts = 0;
  await page.route('**/api/wifi/**', async (route) => {
    posts++;
    expect(route.request().url()).toContain('/forget');
    expect(route.request().postData() ?? '').toBe('');
    await route.fulfill({ status: 202, json: status });
  });
  await page.goto(appURL);
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByLabel('Network name (SSID)').fill('é'.repeat(17));
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(
    page.getByText('Network name must be 1–32 UTF-8 bytes.', { exact: true }),
  ).toBeVisible();
  expect(posts).toBe(0);
  await page.getByRole('button', { name: 'Forget network', exact: true }).click();
  expect(posts).toBe(0);
  await page.getByRole('button', { name: 'Keep network' }).click();
  expect(posts).toBe(0);
  await page.getByRole('button', { name: 'Forget network', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget' }).click();
  await expect(
    page.getByText('Connection change requested. Reconnect and check status.', { exact: true }),
  ).toBeVisible();
  expect(posts).toBe(1);
});

test('lost POST response is unknown and is never retried', async ({ page, appURL }) => {
  let posts = 0;
  await page.route('**/api/wifi/**', async (route) => {
    posts++;
    await route.abort('connectionreset');
  });
  await page.goto(appURL);
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByLabel('Network name (SSID)').fill('open-network');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(
    page.getByText(
      'Request outcome unknown. It may still run on the board; reconnect and check status.',
      { exact: true },
    ),
    // A reset can remain pending until the client's eight-second request deadline.
  ).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(600);
  expect(posts).toBe(1);
});

test('disconnect cancels a status read and old completion cannot update a new session', async ({
  page,
  appURL,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route('**/api/wifi/**', async (route) => {
    reads++;
    if (reads === 1) {
      await held;
      await route.fulfill({ json: { ...status, message: 'obsolete result' } });
    } else await route.fulfill({ json: { ...status, message: 'fresh result' } });
  });
  await page.goto(appURL);
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByRole('button', { name: 'Check Wi-Fi status' }).click();
  await expect(page.getByText('Reading Wi-Fi status…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  release();
  await page.getByRole('button', { name: 'Check Wi-Fi status' }).click();
  await expect(page.getByText('fresh result', { exact: true })).toBeVisible();
  await expect(page.getByText('obsolete result', { exact: true })).toHaveCount(0);
});

test('rejects an unsafe assigned IP without creating a link', async ({ page, appURL }) => {
  await page.route('**/api/wifi/**', async (route) =>
    route.fulfill({ json: { ...status, ip: 'javascript:alert(1)' } }),
  );
  await page.goto(appURL);
  await page.getByText('Wi-Fi', { exact: true }).click();
  await page.getByRole('button', { name: 'Check Wi-Fi status' }).click();
  await expect(
    page.getByText('Could not read Wi-Fi status. Reconnect and check status.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
});
