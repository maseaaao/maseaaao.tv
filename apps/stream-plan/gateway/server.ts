import { join } from 'node:path';
import { file } from 'bun';
import { idPattern, type Operation, project, record } from '../src/model';
import { ActionError, type Bot } from './bot';

export const staticFiles = new Map([
  ['/', 'admin.html'],
  ['/admin', 'admin.html'],
  ['/overlay', 'overlay.html'],
  ['/admin.js', 'admin.js'],
  ['/overlay.js', 'overlay.js'],
  ['/admin.css', 'admin.css'],
  ['/overlay.css', 'overlay.css'],
  ['/unbounded-variable.woff2', 'unbounded-variable.woff2'],
]);

const commands = new Set([
  'createPlan',
  'renamePlan',
  'deletePlan',
  'activate',
  'addItem',
  'editItem',
  'deleteItem',
  'order',
  'delta',
  'settings',
  'page',
]);
const security = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const json = (data: unknown, status = 200) => Response.json(data, { headers: security, status });

interface Reader {
  admin: boolean;
  stream: ReadableStreamDefaultController<string>;
}

interface Peer {
  requestIP: (request: Request) => { address: string } | null;
}

/** The admin belongs to the PC and its own home network, never to the internet. */
function privateAddress(raw: string) {
  const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (address === '::1' || address.startsWith('127.')) {
    return true;
  }
  const [first, second] = address.split('.').map(Number);
  if (first === 10 || (first === 192 && second === 168)) {
    return true;
  }
  if (first === 172 && second !== undefined && second >= 16 && second <= 31) {
    return true;
  }
  const lower = address.toLowerCase();
  return lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd');
}

export function createRoutes(assets: string, bot: Pick<Bot, 'current' | 'mutate'>) {
  const readers = new Set<Reader>();

  function notify(reader: Reader) {
    // Slow clients reconnect for a snapshot instead of accumulating a private queue.
    if ((reader.stream.desiredSize ?? 0) <= 0) {
      reader.stream.close();
      readers.delete(reader);
      return;
    }
    const { state, online, error } = bot.current;
    const data = {
      data: state && (reader.admin ? state : project(state)),
      now: Date.now(),
      online,
      ...(reader.admin ? { error } : {}),
    };
    reader.stream.enqueue(`data: ${JSON.stringify(data)}\n\n`);
  }

  const publish = () => {
    for (const reader of readers) {
      notify(reader);
    }
  };

  // A lightweight SSE heartbeat also refreshes the client clock. It never reads the bot.
  const timer = setInterval(publish, 10_000);

  function events(request: Request, admin: boolean) {
    let reader: Reader;
    const remove = () => {
      if (readers.delete(reader)) {
        reader.stream.close();
      }
    };
    const stream = new ReadableStream<string>({
      cancel() {
        readers.delete(reader);
        request.signal.removeEventListener('abort', remove);
      },
      start(controller) {
        reader = { admin, stream: controller };
        readers.add(reader);
        if (request.signal.aborted) {
          remove();
        } else {
          request.signal.addEventListener('abort', remove, { once: true });
          notify(reader);
        }
      },
    });
    return new Response(stream, {
      headers: { ...security, 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
  }

  function trusted(request: Request, server: Peer) {
    const address = server.requestIP(request)?.address;
    return address !== undefined && privateAddress(address);
  }

  const missing = () => json({ message: 'Маршрут отсутствует.' }, 404);
  const lanOnly = () =>
    json({ message: 'Админка доступна только с этого ПК и из домашней сети.' }, 403);

  function read(request: Request, path: string, server: Peer) {
    const asset = staticFiles.get(path);
    if (asset) {
      return new Response(file(join(assets, asset)), { headers: security });
    }
    switch (path) {
      case '/api/overlay':
        return events(request, false);
      case '/api/admin':
        return trusted(request, server) ? events(request, true) : lanOnly();
      case '/api/session':
        return json({ authenticated: trusted(request, server) });
      default:
        return missing();
    }
  }

  async function write(request: Request, path: string, authority: string, server: Peer) {
    if (path !== '/api/edit') {
      return missing();
    }
    if (
      request.headers.get('Origin') !== `http://${authority}` ||
      request.headers.get('X-Stream-Plan') !== '1' ||
      request.headers.get('Content-Type') !== 'application/json'
    ) {
      return json({ message: 'Запрос с другого сайта отклонён.' }, 403);
    }
    try {
      if (!trusted(request, server)) {
        return lanOnly();
      }
      const operation = readOperation(await readJson(request, 65_536));
      if (!trusted(request, server)) {
        return lanOnly();
      }
      return json({ revision: await bot.mutate(operation) });
    } catch (error) {
      if (error instanceof ActionError) {
        const status =
          { conflict: 409, expired: 409, offline: 503, timeout: 504 }[error.code] ?? 400;
        return json({ code: error.code, message: error.message }, status);
      }
      return json({ code: 'gateway', message: 'Шлюз не смог обработать запрос.' }, 500);
    }
  }

  function routes(host: string, port: number) {
    const authority = port === 80 ? host : `${host}:${port}`;
    return (request: Request, server: Peer) => {
      if (request.headers.get('Host') !== authority) {
        return json({ message: 'Неизвестный адрес шлюза.' }, 421);
      }
      const { pathname } = new URL(request.url);
      switch (request.method) {
        case 'GET':
          return read(request, pathname, server);
        case 'POST':
          return write(request, pathname, authority, server);
        default:
          return missing();
      }
    };
  }

  return {
    close() {
      clearInterval(timer);
      for (const reader of readers) {
        reader.stream.close();
      }
      readers.clear();
    },
    publish,
    routes,
  };
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  const reader = request.body?.getReader();
  const invalid = new ActionError('invalid', 'Требуется JSON допустимого размера.');
  if (!reader) {
    throw invalid;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: Read one chunk at a time to enforce the limit before buffering.
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > limit) {
        throw invalid;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (cause) {
    await reader.cancel().catch(() => undefined);
    // biome-ignore lint/style/useErrorCause: ActionError forwards its third argument to Error.
    throw new ActionError(invalid.code, invalid.message, { cause });
  } finally {
    reader.releaseLock();
  }
}

function readOperation(value: unknown): Operation {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    typeof value.operationId !== 'string' ||
    !idPattern.test(value.operationId) ||
    !Number.isSafeInteger(value.baseRevision) ||
    !Number.isSafeInteger(value.operationAt) ||
    !record(value.edit) ||
    typeof value.edit.type !== 'string' ||
    !commands.has(value.edit.type)
  ) {
    throw new ActionError('invalid', 'Недопустимая операция «Плана эфира».');
  }
  return value as unknown as Operation;
}
