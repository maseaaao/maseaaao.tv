import { spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { file, serve, write } from 'bun';
import { Bot } from './bot';
import { createRoutes, staticFiles } from './server';

const { values } = parseArgs({
  options: {
    'bot-port': { type: 'string' },
    help: { type: 'boolean' },
    'lan-ip': { type: 'string' },
    port: { type: 'string' },
  },
});

const digits = /^\d+$/;
const home = dirname(process.execPath);
const lock = join(home, 'gateway.lock');
const log = join(home, 'gateway.log');
const settingsFile = join(home, 'gateway.json');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Machine settings live next to the EXE, outside the distribution ZIP. CLI wins. */
async function configuration() {
  let saved: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await file(settingsFile).text());
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      saved = parsed as Record<string, unknown>;
    }
  } catch {
    saved = {};
  }
  const text = (key: string) =>
    typeof saved[key] === 'string' ? (saved[key] as string) : undefined;
  return {
    botPort: values['bot-port'] ?? text('botPort') ?? '8080',
    lanIp: values['lan-ip'] ?? text('lanIp'),
    port: values.port ?? text('port') ?? '17685',
  };
}

// The EXE is a windowed build, so diagnostics go to a small file next to it.
async function note(message: string) {
  console.log(message);
  await write(log, `${new Date().toISOString()} ${message}\n`).catch(() => undefined);
}

function port(value: string) {
  const number = Number(value);
  if (!digits.test(value) || number < 1 || number > 65_535) {
    throw new Error(`Некорректный порт: ${value}`);
  }
  return number;
}

function privateAddress(ip: string) {
  const [first, second] = ip.split('.').map(Number);
  const local = Object.values(networkInterfaces())
    .flat()
    .some((entry) => entry?.family === 'IPv4' && !entry.internal && entry.address === ip);
  return (
    local &&
    (first === 10 ||
      (first === 172 && second !== undefined && second >= 16 && second <= 31) ||
      (first === 192 && second === 168))
  );
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A stale lock may point at a recycled PID; only our own image is taken over. */
function ours(pid: number) {
  const tasklist = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe');
  const check = spawnSync(tasklist, ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return check.stdout.toLowerCase().includes('stream-plan.exe');
}

async function waitGone(pid: number, attempts: number): Promise<boolean> {
  if (!running(pid)) {
    return true;
  }
  if (attempts <= 0) {
    return false;
  }
  await sleep(100);
  return waitGone(pid, attempts - 1);
}

async function takeOver() {
  let previous = 0;
  try {
    previous = Number((await file(lock).text()).trim());
  } catch {
    previous = 0;
  }
  if (
    Number.isSafeInteger(previous) &&
    previous > 0 &&
    previous !== process.pid &&
    running(previous) &&
    ours(previous)
  ) {
    await note(`Заменяю предыдущий экземпляр (PID ${previous}).`);
    try {
      process.kill(previous);
    } catch {
      /* already gone */
    }
    if (!(await waitGone(previous, 30))) {
      process.kill(previous, 'SIGKILL');
      await waitGone(previous, 10);
    }
  }
  await write(lock, String(process.pid));
}

async function listen(
  hosts: string[],
  routes: ReturnType<typeof createRoutes>,
  http: number,
  attempt = 1,
): Promise<void> {
  try {
    for (const host of hosts) {
      serve({
        fetch: routes.routes(host, http),
        hostname: host,
        idleTimeout: 30,
        port: http,
      });
    }
  } catch (cause) {
    // The previous process may still be releasing the socket.
    if (attempt >= 30) {
      throw new Error(
        `Не удалось открыть http://${hosts[0]}:${http} — проверьте адрес и занятость порта. URL не изменён.`,
        { cause },
      );
    }
    await sleep(100);
    await listen(hosts, routes, http, attempt + 1);
  }
}

async function start() {
  if (values.help) {
    console.log('stream-plan.exe [--port 17685] [--bot-port 8080] [--lan-ip <IPv4 ПК>]');
    return;
  }
  const settings = await configuration();
  const http = port(settings.port);
  const ws = port(settings.botPort);
  const lan = settings.lanIp;
  if (lan && !privateAddress(lan)) {
    throw new Error(`LAN-адрес ${lan} не назначен частному IPv4-интерфейсу этого ПК.`);
  }
  const assets = join(home, 'web');
  await Promise.all(
    Array.from(new Set(staticFiles.values()), async (name) => {
      const path = join(assets, name);
      if (!(await file(path).exists())) {
        throw new Error(`В комплекте отсутствует ${path}.`);
      }
    }),
  );
  await takeOver();
  const bot = new Bot(ws, process.env.STREAM_PLAN_BOT_PASSWORD, () => app.publish());
  const app = createRoutes(assets, bot);
  const hosts = lan ? ['127.0.0.1', lan] : ['127.0.0.1'];
  await listen(hosts, app, http);
  await note(`OBS: http://127.0.0.1:${http}/overlay\nАдминка: http://127.0.0.1:${http}/admin`);
  if (lan) {
    await note(`Админка на телефоне (доверенная LAN): http://${lan}:${http}/admin`);
  }
  await note(`Streamer.bot: ws://127.0.0.1:${ws}/. Остановка шлюза: Ctrl+C.`);
  await bot.start();
}

try {
  await start();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Ошибка запуска шлюза.';
  console.error(message);
  await write(log, `${new Date().toISOString()} ${message}\n`).catch(() => undefined);
  process.exit(1);
}
