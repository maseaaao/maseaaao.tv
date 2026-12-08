import { expect, test } from 'bun:test';
import { createRoutes } from '../gateway/server';
import { createDemo } from '../src/demo';
import { newId } from '../src/model';

const state = createDemo();
const peer = (address: string) => ({
  requestIP: () => ({ address }),
});

function harness() {
  let called = false;
  const app = createRoutes(import.meta.dirname, {
    current: { error: null, online: true, state },
    mutate: () => {
      called = true;
      return Promise.resolve(state.revision);
    },
  });
  const send = app.routes('127.0.0.1', 17_685);
  const host = '127.0.0.1:17685';
  const request = (path: string, init?: RequestInit, address = '127.0.0.1') =>
    send(
      new Request(`http://${host}${path}`, {
        ...init,
        headers: { Host: host, ...init?.headers },
      }),
      peer(address),
    );
  return { app, called: () => called, request };
}

async function firstEvent(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response body');
  }
  const { value } = await reader.read();
  await reader.cancel();
  return typeof value === 'string' ? value : new TextDecoder().decode(value);
}

const edit = () => ({
  baseRevision: 0,
  edit: { planId: null, type: 'activate' },
  operationAt: Date.now(),
  operationId: newId(),
});

function headers(host = '127.0.0.1:17685') {
  return { 'Content-Type': 'application/json', Origin: `http://${host}`, 'X-Stream-Plan': '1' };
}

test('home network opens the admin and writes without pairing; public addresses do not', async () => {
  const { app, called, request } = harness();
  try {
    const lan = await request('/api/admin', undefined, '192.168.10.42');
    expect(lan.status).toBe(200);
    expect(await firstEvent(lan)).toContain('Выбрать карту');
    expect((await request('/api/admin', undefined, '8.8.8.8')).status).toBe(403);
    expect((await request('/api/session', undefined, '10.0.0.7')).status).toBe(200);
    expect((await request('/api/pairing')).status).toBe(404);
    const post = (path: string, body: unknown, init?: RequestInit, address = '192.168.10.42') =>
      request(
        path,
        { body: JSON.stringify(body), headers: headers(), method: 'POST', ...init },
        address,
      );
    expect((await post('/api/edit', edit())).status).toBe(200);
    expect(called()).toBe(true);
    expect(
      (await post('/api/edit', edit(), { headers: { ...headers(), Origin: 'http://evil' } }))
        .status,
    ).toBe(403);
    expect((await post('/api/edit', edit(), undefined, '8.8.8.8')).status).toBe(403);
    expect((await post('/api/edit', { ...edit(), edit: { type: 'GetGlobals' } })).status).toBe(400);
    const privatePaths = [
      '/streamerbot-import.txt',
      '/action.cs',
      '/api/DoAction',
      '/relink/gateway.js',
    ];
    expect(
      (await Promise.all(privatePaths.map((path) => request(path)))).map(({ status }) => status),
    ).toEqual([404, 404, 404, 404]);
    const viewer = await request('/api/overlay');
    const projection = await firstEvent(viewer);
    expect(projection).not.toContain('Выбрать карту');
    expect(projection).not.toContain('plans');
  } finally {
    app.close();
  }
});

test('foreign host header is rejected', async () => {
  const { app, request } = harness();
  try {
    expect(
      (await request('/api/session', { headers: { Host: 'foreign.example:17685' } })).status,
    ).toBe(421);
  } finally {
    app.close();
  }
});
