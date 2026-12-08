import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'bun';
import { encodeImport } from './import-code';

const project = resolve(import.meta.dirname, '..');
const root = resolve(project, '../..');
const version = (await readFile(join(root, '.bun-version'), 'utf8')).trim();
assert.equal(process.versions.bun, version, `Используйте Bun ${version} из .bun-version`);
const output = join(root, 'dist/stream-plan');
const web = join(output, 'web');
const relink = join(output, 'relink');
const source = join(project, 'src');
await rm(output, { force: true, recursive: true });
await mkdir(web, { recursive: true });
await mkdir(relink);
const entries = ['admin', 'overlay'];
await build({
  entrypoints: entries.flatMap((name) => [join(source, `${name}.ts`), join(source, `${name}.css`)]),
  minify: true,
  naming: { asset: '[name].[ext]', entry: '[name].[ext]' },
  outdir: web,
  target: 'browser',
});
await Promise.all(
  entries.map(async (name) => {
    const html = await readFile(join(source, `${name}.html`), 'utf8');
    await writeFile(join(web, `${name}.html`), html.replace(`./${name}.ts`, `./${name}.js`));
  }),
);
await build({
  entrypoints: [join(project, 'gateway/main.ts')],
  minify: true,
  naming: 'gateway.js',
  outdir: relink,
  target: 'bun',
});
const compile = await build({
  compile: {
    autoloadBunfig: false,
    autoloadDotenv: false,
    outfile: join(output, 'stream-plan.exe'),
    target: 'bun-windows-x64',
    windows: { hideConsole: true },
  },
  entrypoints: [join(relink, 'gateway.js')],
  minify: true,
});
assert(compile.success, 'Не удалось собрать Windows x64 EXE');
await writeFile(join(output, 'streamerbot-import.txt'), encodeImport());
await copyFile(join(project, 'streamerbot/action.cs'), join(output, 'action.cs'));
await copyFile(join(project, 'README.md'), join(output, 'README.md'));
const licenses = join(output, 'licenses');
await mkdir(licenses);
await copyFile(
  fileURLToPath(import.meta.resolve('@maseaaao/design/license')),
  join(licenses, 'Unbounded-OFL.txt'),
);
const client = fileURLToPath(import.meta.resolve('@streamerbot/client'));
await copyFile(resolve(dirname(client), '../LICENSE'), join(licenses, 'Streamer.bot-client.txt'));
const uncrypto = createRequire(client).resolve('uncrypto');
await copyFile(resolve(dirname(uncrypto), '../LICENSE'), join(licenses, 'uncrypto.txt'));
await copyFile(join(project, 'Bun-LICENSE.txt'), join(licenses, 'Bun-LICENSE.md'));
console.log(`Собрано: ${output}`);
