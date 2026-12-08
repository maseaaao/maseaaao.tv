import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path, { extname } from 'node:path';
import process from 'node:process';
import {
  type ConfigEnv,
  createServer,
  isFileLoadingAllowed,
  normalizePath,
  type PluginOption,
  type ServerOptions,
  type UserConfig,
  type ViteDevServer,
} from 'vite';

interface GuestPage {
  height: number | null;
  label: string;
  path: string;
  width: number | null;
}
interface ProjectPage {
  height: number | null;
  label: string;
  url: string;
  width: number | null;
}
interface ProjectDefinition {
  demo?: boolean;
  guestPages?: () => GuestPage[];
  id: string;
  importConfig: () => Promise<UserConfig>;
  label: string;
  pageOnly?: boolean;
  port: number;
}
interface ProjectInfo {
  hint: string | null;
  id: string;
  label: string;
  pages: ProjectPage[];
  url: string | null;
}

const root = realpathSync(new URL('../', import.meta.url));
const host = '127.0.0.1';
const launcherPort = 5180;
const running: ViteDevServer[] = [];
const info: ProjectInfo[] = [];
const projectPages = new Map<string, () => ProjectPage[]>();
const devEnvironment: ConfigEnv = { command: 'serve', isPreview: false, mode: 'development' };

const importDefaultConfig = async (app: string, env: ConfigEnv = devEnvironment) => {
  const module = await import(`../apps/${app}/vite.config.ts`);
  const value = module.default;
  return typeof value === 'function' ? value(env) : value;
};

const artworkRoot = path.resolve(root, 'artwork');
const CANVAS_SIZE = /style="width:(\d+(?:\.\d+)?)px;height:(\d+(?:\.\d+)?)px/;
const HTML_SUFFIX = /\.html$/;
// Размеры viewport для экспорта; в dev масштабируем весь iframe, а не перевёрстываем
// композицию под размер предпросмотра. Сцены уже задают canvas в разметке.
const artworkViewports: Record<string, readonly [number, number]> = {
  'banners/offline.html': [1920, 1080],
  'banners/twitch.html': [1200, 480],
  'banners/youtube.html': [2560, 1440],
  'brand/icon.html': [512, 512],
  'brand/og.html': [1200, 630],
  'brand/subscribe.html': [512, 512],
  'logo/maseaaao.html': [1920, 540],
  'wallpapers/desktop-4k.html': [3840, 2160],
  'wallpapers/portrait-4k.html': [2160, 3840],
};
const pageSize = (
  source: string,
  name: string,
): { width: number | null; height: number | null } => {
  const match = source.match(CANVAS_SIZE);
  if (match) {
    return { height: Number(match[2]), width: Number(match[1]) };
  }
  const viewport = name.startsWith('twitch-description/') ? [640, 128] : artworkViewports[name];
  return viewport ? { height: viewport[1], width: viewport[0] } : { height: null, width: null };
};
const artworkPages = (): GuestPage[] => {
  const pages: GuestPage[] = [];
  const walk = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(directory, entry.name), `${prefix}${entry.name}/`);
        continue;
      }
      if (entry.name.endsWith('.html')) {
        const source = prefix + entry.name;
        const size = pageSize(readFileSync(path.join(directory, entry.name), 'utf8'), source);
        pages.push({ label: source.replace(HTML_SUFFIX, ''), path: `/${source}`, ...size });
      }
    }
  };
  walk(artworkRoot, '');
  return pages.sort((first, second) => first.label.localeCompare(second.label));
};
const artworkOutsideAssets = (): PluginOption => ({
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      let name: string;
      try {
        name = decodeURIComponent(
          new URL(request.url || '/', 'http://localhost').pathname.slice(1),
        );
      } catch {
        next();
        return;
      }
      const types: Record<string, string> = {
        '.jpg': 'image/jpeg',
        '.mp3': 'audio/mpeg',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp',
      };
      const outside = path.resolve(root, name);
      const type = types[extname(outside).toLowerCase()];
      const allowedRoots = ['apps/website/public', 'dist/artwork'].map((directory) =>
        path.resolve(root, directory),
      );
      const within = (file: string, directory: string) => file.startsWith(directory + path.sep);
      if (
        !type ||
        existsSync(path.resolve(artworkRoot, name)) ||
        !allowedRoots.some((directory) => within(outside, directory))
      ) {
        next();
        return;
      }
      try {
        const actual = realpathSync(outside);
        if (
          !(
            allowedRoots.some((directory) => within(actual, directory)) &&
            statSync(actual).isFile() &&
            isFileLoadingAllowed(server.config, normalizePath(outside)) &&
            isFileLoadingAllowed(server.config, normalizePath(actual))
          )
        ) {
          next();
          return;
        }
        response.setHeader('Content-Type', type);
        response.end(readFileSync(actual));
      } catch {
        next();
      }
    });
  },
  name: 'artwork-outside-assets',
});
const artworkConfig = async (): Promise<UserConfig> => ({
  appType: 'mpa',
  plugins: [artworkOutsideAssets()],
  root: artworkRoot,
});

const streamInfoRoot = path.resolve(root, 'apps/stream-info');
const prepareStreamInfo = async (): Promise<UserConfig> => {
  const generated = spawn('bun', ['run', 'generate-import'], {
    cwd: streamInfoRoot,
    stdio: 'inherit',
  });
  const code = await new Promise<number>((resolve, reject) => {
    generated.on('error', reject);
    generated.on('close', (closed) => resolve(closed ?? 1));
  });
  if (code !== 0) {
    throw new Error('Не удалось подготовить Streamer.bot Import');
  }
  return importDefaultConfig('stream-info');
};

const definitions: ProjectDefinition[] = [
  {
    id: 'website',
    importConfig: () => importDefaultConfig('website'),
    label: 'Website',
    port: 5181,
  },
  {
    demo: true,
    id: 'stream-info',
    importConfig: prepareStreamInfo,
    label: 'Stream Info',
    port: 5182,
  },
  {
    guestPages: () => [
      { height: null, label: 'Админка', path: '/admin.html?demo=1', width: null },
      { height: 420, label: 'Виджет OBS', path: '/overlay.html?demo=1', width: 520 },
    ],
    id: 'stream-plan',
    importConfig: () => importDefaultConfig('stream-plan'),
    label: 'План эфира',
    pageOnly: true,
    port: 5187,
  },
  {
    demo: true,
    id: 'tuna',
    importConfig: () => importDefaultConfig('tuna-widget'),
    label: 'Tuna',
    port: 5183,
  },
  {
    id: 'social-strip',
    importConfig: () =>
      importDefaultConfig('obs-widgets', {
        command: 'serve',
        isPreview: false,
        mode: 'social-strip',
      }),
    label: 'OBS Widgets',
    port: 5184,
  },
  {
    id: 'ui-gallery',
    importConfig: () => importDefaultConfig('ui-gallery'),
    label: 'UI Gallery',
    port: 5185,
  },
  {
    guestPages: artworkPages,
    id: 'artwork',
    importConfig: artworkConfig,
    label: 'Artwork',
    pageOnly: true,
    port: 5186,
  },
];

const projectsData = (): PluginOption => ({
  configureServer(server) {
    server.watcher.add(artworkRoot);
    server.watcher.on('all', (event, file) => {
      if (
        ['add', 'change', 'unlink'].includes(event) &&
        file.endsWith('.html') &&
        normalizePath(file).startsWith(normalizePath(artworkRoot) + '/')
      ) {
        server.ws.send({ event: 'projects-changed', type: 'custom' });
      }
    });
    server.middlewares.use((request, response, next) => {
      const target = new URL(request.url || '/', 'http://localhost');
      if (target.pathname !== '/projects.json') {
        next();
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.setHeader('Cache-Control', 'no-store');
      const projects = info.map((project) => ({
        ...project,
        pages: projectPages.get(project.id)?.() ?? project.pages,
      }));
      response.end(JSON.stringify({ projects }));
    });
  },
  name: 'dev-launcher-projects',
});

const listen = async (config: UserConfig, port: number): Promise<string | null> => {
  const options: ServerOptions = { ...config.server, host, port };
  const server = await createServer({ configFile: false, ...config, server: options });
  running.push(server);
  await server.listen();
  return server.resolvedUrls?.local[0] ?? null;
};

const startProject = async (definition: ProjectDefinition): Promise<void> => {
  try {
    const config = await definition.importConfig();
    const url = await listen(config, definition.port);
    const readPages = () =>
      (definition.guestPages?.() ?? []).map((guest) => ({
        height: guest.height,
        label: guest.label,
        url: new URL(guest.path, url ?? 'http://localhost/').href,
        width: guest.width,
      }));
    projectPages.set(definition.id, readPages);
    const pages = readPages();
    const shown = definition.pageOnly
      ? null
      : url && (definition.demo ? new URL('?demo=1', url).href : url);
    info.push({
      hint: shown === null && !definition.pageOnly ? 'Dev-сервер не запустился' : null,
      id: definition.id,
      label: definition.label,
      pages,
      url: shown,
    });
  } catch (error) {
    info.push({
      hint: error instanceof Error ? error.message : String(error),
      id: definition.id,
      label: definition.label,
      pages: [],
      url: null,
    });
  }
};

const start = async (): Promise<string | null> => {
  // Каждый определённый проект слушает свой порт: запуск параллелен, порядок вывода
  // сохраняется за счёт накопления результатов в порядке определений.
  await Promise.all(definitions.map(startProject));
  const launcherRoot = path.resolve(root, 'apps/dev-launcher/src');
  return listen(
    { appType: 'spa', logLevel: 'warn', plugins: [projectsData()], root: launcherRoot },
    launcherPort,
  );
};

const shutdown = async (): Promise<void> => {
  // Серверы независимы друг от друга, закрываются параллельно.
  await Promise.all(running.map((server) => server.close()));
  process.exit(0);
};

process.on('SIGINT', async () => {
  await shutdown();
});
process.on('SIGTERM', async () => {
  await shutdown();
});

try {
  const launcher = await start();
  for (const project of info) {
    console.log(`— ${project.label}: ${project.url ?? project.hint}`);
  }
  console.log(`Меню: ${launcher ?? `http://${host}:${launcherPort}/`}`);
} catch (error) {
  for (const project of info) {
    console.error(`— ${project.label}: ${project.hint}`);
  }
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
}
// Держим процесс живым, пока dev-серверы не остановят по SIGINT/SIGTERM.
await new Promise<never>(() => {
  // Обработчик никогда не вызывает resolve — это и есть намерение.
});
