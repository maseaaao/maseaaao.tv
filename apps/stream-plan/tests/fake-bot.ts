import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { type ServerWebSocket, serve } from 'bun';
import { ACTION_ID, CODE_EVENT, newId, type Operation, type State } from '../src/model';

interface Reply {
  events: {
    eventName: string;
    args: { requestId?: string; state?: State; code?: string; revision?: number };
  }[];
  id: string;
  obs: { sceneUuid: string; sceneItemId: number; sourceName: string; enabled: boolean }[];
  ok: boolean;
}

interface SocketData {
  authed: boolean;
  subscribed: boolean;
}

export function fakeBot(harness: string, document: string, port = 0, password?: string) {
  const runner = spawn('dotnet', [harness, document], { stdio: ['pipe', 'pipe', 'inherit'] });
  const readers = createInterface({ input: runner.stdout });
  const pending = new Map<string, (reply: Reply) => void>();
  readers.on('line', (line) => {
    const reply = JSON.parse(line) as Reply;
    pending.get(reply.id)?.(reply);
    pending.delete(reply.id);
  });
  const sockets = new Set<ServerWebSocket<SocketData>>();
  const info = {
    instanceId: 'stream-plan-test',
    name: 'Подставной Streamer.bot',
    version: '1.0.7',
  };
  const salt = 'stream-plan-test-salt';
  const challenge = 'stream-plan-test-challenge';
  const hash = (value: string) => createHash('sha256').update(value).digest('base64');
  let mutations = 0;
  let lastError: Error | undefined;
  let suppressReply = false;
  let staleSnapshot: Reply['events'][number] | undefined;

  function apply(args: unknown): Promise<Reply> {
    const id = newId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('C# harness did not answer'));
      }, 5000);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      runner.stdin.write(`${JSON.stringify({ args, id })}\n`);
    });
  }

  function announce(data: Reply['events'][number]) {
    for (const socket of sockets) {
      if (socket.data.subscribed) {
        socket.send(
          JSON.stringify({
            data,
            event: { source: 'Custom', type: 'CodeEvent' },
            timeStamp: new Date().toISOString(),
          }),
        );
      }
    }
  }

  async function act(args: { command: string }, answer: () => void) {
    const mutation = args.command === 'mutate';
    if (mutation) {
      mutations += 1;
    }
    const eventFirst = mutations % 2 === 1;
    if (!eventFirst) {
      answer();
    }
    const response = await apply(args);
    for (const data of response.events) {
      if (!mutation && data.args.requestId && staleSnapshot) {
        announce({
          ...staleSnapshot,
          args: { ...staleSnapshot.args, requestId: data.args.requestId },
        });
        staleSnapshot = undefined;
      } else if (!(mutation && suppressReply && data.args.requestId)) {
        announce(data);
      }
    }
    if (mutation) {
      suppressReply = false;
    }
    if (eventFirst) {
      answer();
    }
  }

  const server = serve<SocketData>({
    fetch(request, host) {
      if (!host.upgrade(request, { data: { authed: !password, subscribed: false } })) {
        return new Response('WebSocket only', { status: 400 });
      }
    },
    hostname: '127.0.0.1',
    port,
    websocket: {
      close(socket) {
        sockets.delete(socket);
      },
      async message(socket, raw) {
        const msg = JSON.parse(String(raw));
        const answer = (fields: object = {}) =>
          socket.send(JSON.stringify({ id: msg.id, status: 'ok', ...fields }));
        try {
          if (msg.request === 'Authenticate') {
            socket.data.authed = Boolean(
              password && msg.authentication === hash(`${hash(`${password}${salt}`)}${challenge}`),
            );
            answer({ status: socket.data.authed ? 'ok' : 'error' });
            return;
          }
          if (!socket.data.authed) {
            answer({ status: 'error' });
            return;
          }
          switch (msg.request) {
            case 'GetInfo':
              answer({ info });
              break;
            case 'GetEvents':
              answer({ events: { Custom: ['CodeEvent'] } });
              break;
            case 'Subscribe':
              assert.deepEqual(msg.events, { Custom: ['CodeEvent'] });
              socket.data.subscribed = true;
              answer();
              break;
            case 'DoAction':
              assert(socket.data.subscribed, 'Subscription must precede DoAction');
              assert.equal(msg.action.id, ACTION_ID);
              await act(msg.args, answer);
              break;
            default:
              answer({ status: 'error' });
          }
        } catch (error) {
          lastError = error as Error;
          answer({ status: 'error' });
        }
      },
      open(socket) {
        sockets.add(socket);
        socket.send(
          JSON.stringify({
            info,
            request: 'Hello',
            ...(password ? { authentication: { challenge, salt } } : {}),
          }),
        );
      },
    },
  });

  return {
    async direct(operation: Operation) {
      const response = await apply({ command: 'mutate', payloadJson: JSON.stringify(operation) });
      for (const data of response.events) {
        assert.equal(data.eventName, CODE_EVENT);
        assert.equal(data.args.requestId ?? null, null);
        announce(data);
      }
      return response;
    },
    dropNextReply() {
      suppressReply = true;
    },
    get failure() {
      return lastError;
    },
    get mutations() {
      return mutations;
    },
    port: server.port as number,
    async reading() {
      return (await apply({ command: 'getState', requestId: newId() })).events[0]?.args;
    },
    async snapshot() {
      const response = await apply({ command: 'getState', requestId: newId() });
      const state = response.events[0]?.args.state;
      assert(state);
      return state;
    },
    async staleOnce() {
      const { events } = await apply({ command: 'getState', requestId: newId() });
      [staleSnapshot] = events;
    },
    async stop() {
      for (const socket of sockets) {
        socket.close(1012, 'Test reconnect');
      }
      await server.stop(true);
      runner.stdin.end();
      if (runner.exitCode === null) {
        await new Promise<void>((resolve) => runner.once('exit', () => resolve()));
      }
    },
    togglePanel() {
      return apply({ command: 'togglePanel' });
    },
  };
}
