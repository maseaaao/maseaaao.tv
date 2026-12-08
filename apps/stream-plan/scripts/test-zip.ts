import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from 'bun';
import { type Browser, chromium, type Page } from 'playwright-core';
import type { Feed } from '../src/client';
import {
  type Edit,
  newId,
  OPERATION_WINDOW,
  type Operation,
  type Projection,
  type State,
} from '../src/model';
import { fakeBot } from '../tests/fake-bot';

const [unpacked, screenshots] = process.argv.slice(2);
assert(
  unpacked && screenshots && process.env.STREAMERBOT_ROOT,
  'Usage: test:zip <unpacked product> <screenshots>; set STREAMERBOT_ROOT',
);
assert.equal(process.platform, 'win32', 'test:zip launches the Windows EXE');
const product = resolve(unpacked);
const output = resolve(screenshots);
const temporary = await mkdtemp(
  join(process.env.TEMP ? join(process.env.TEMP, 'opencode') : tmpdir(), 'stream-plan-test-'),
);
const documentPath = join(temporary, 'persistent.json');
const testPassword = 'test-harness-password';
const harnessBuild = spawnSync(
  'dotnet',
  [
    'build',
    join(import.meta.dirname, '../tests/csharp/PlanActionHarness.csproj'),
    '--configuration',
    'Release',
    '--output',
    temporary,
  ],
  { stdio: 'inherit', timeout: 120_000 },
);
assert.equal(harnessBuild.status, 0);
const harness = join(temporary, 'PlanActionHarness.dll');
let bot = fakeBot(harness, documentPath, 0, testPassword);
{
  const hidden = await bot.togglePanel();
  assert.equal(hidden.ok, true);
  assert.deepEqual(
    hidden.obs.map((item) => item.enabled),
    [false, false],
  );
  const shown = await bot.togglePanel();
  assert.equal(shown.ok, true);
  assert.deepEqual(
    shown.obs.map((item) => item.enabled),
    [true, true],
  );
  console.log('OBS: togglePanel hides and restores both canvases.');
}
const reserved = serve({ fetch: () => new Response(), hostname: '127.0.0.1', port: 0 });
const { port } = reserved;
await reserved.stop();
const url = `http://127.0.0.1:${port}`;
const headers = { 'Content-Type': 'application/json', Origin: url, 'X-Stream-Plan': '1' };
const exe = join(product, 'stream-plan.exe');
let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
let browser: Browser | undefined;

async function startGateway() {
  const child = spawn(exe, ['--port', `${port}`, '--bot-port', `${bot.port}`], {
    cwd: temporary,
    env: { ...process.env, PATH: '', Path: '', STREAM_PLAN_BOT_PASSWORD: testPassword },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((done) => child.once('exit', done));
  let logs = '';
  try {
    await new Promise<void>((ready, reject) => {
      const timer = setTimeout(() => reject(new Error(`EXE timeout: ${logs}`)), 7000);
      child.once('error', reject);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`EXE exit ${code}: ${logs}`));
      });
      child.stderr.on('data', (chunk) => {
        logs += String(chunk);
      });
      child.stdout.on('data', (chunk) => {
        logs += String(chunk);
        if (logs.includes(`${url}/overlay`)) {
          clearTimeout(timer);
          ready();
        }
      });
    });
  } catch (error) {
    child.kill();
    throw error;
  }
  return {
    pid: child.pid,
    async stop() {
      child.kill();
      await exited;
    },
  };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, attempts: number): Promise<boolean> {
  if (!alive(pid)) {
    return true;
  }
  if (attempts <= 0) {
    return false;
  }
  await new Promise((done) => setTimeout(done, 100));
  return waitDead(pid, attempts - 1);
}

async function expectTakeover() {
  const previous = gateway?.pid;
  assert(previous, 'Gateway is not running');
  const duplicate = spawn(exe, ['--port', `${port}`, '--bot-port', `${bot.port}`], {
    cwd: temporary,
    env: { ...process.env, PATH: '', Path: '', STREAM_PLAN_BOT_PASSWORD: testPassword },
    stdio: 'ignore',
  });
  const exited = new Promise<number | null>((done) => duplicate.once('exit', done));
  assert(await waitDead(previous, 80), 'Previous gateway is still running');
  const response = await fetch(`${url}/admin`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  gateway = {
    pid: duplicate.pid,
    async stop() {
      duplicate.kill();
      await exited;
    },
  };
  console.log('Single instance: duplicate closed the previous gateway and serves the same URL.');
}

async function event<T>(path: string) {
  const response = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200);
  assert(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: An SSE event can span multiple streamed chunks.
      const { value, done } = await reader.read();
      assert(!done, 'SSE ended before the initial snapshot');
      buffered += decoder.decode(value, { stream: true });
      const end = buffered.indexOf('\n\n');
      if (end !== -1) {
        assert(buffered.startsWith('data: '));
        return {
          body: buffered.slice(6, end),
          frame: JSON.parse(buffered.slice(6, end)) as Feed<T>,
        };
      }
    }
  } finally {
    await reader.cancel();
  }
}

async function send(op: Operation, expected = 200) {
  const response = await fetch(`${url}/api/edit`, {
    body: JSON.stringify(op),
    headers,
    method: 'POST',
    signal: AbortSignal.timeout(11_000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

function operation(edit: Edit, baseRevision: number): Operation {
  return { baseRevision, edit, operationAt: Date.now(), operationId: newId() };
}

async function go(page: Page, path: string) {
  const response = await page.goto(`${url}${path}`, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200);
}

async function collapsed(page: Page) {
  await page.locator('.plan-frame').waitFor({ state: 'attached' });
  await page.locator('.plan-frame').waitFor({ state: 'hidden' });
}

async function text(page: Page, value: string) {
  await page.getByText(value, { exact: true }).first().waitFor({ state: 'visible' });
}

async function counters(pages: Page[], value: string) {
  const [expectedNumber, expectedGoal] = value.split(' / ');
  const number = expectedNumber ?? '';
  await Promise.all(
    pages.map((page) =>
      page.waitForFunction(
        ([n, g]) =>
          Array.from(globalThis.document.querySelectorAll('.plan-row__value')).some((entry) => {
            const current = (
              entry.querySelector('.plan-row__number')?.textContent ?? ''
            ).replaceAll(' ', '');
            const goal = (entry.querySelector('.plan-row__goal')?.textContent ?? '').replaceAll(
              ' ',
              '',
            );
            return current === (n ?? '') && (g ? goal === `из${g}` : goal === '');
          }),
        [number, expectedGoal],
      ),
    ),
  );
}

async function geometry(page: Page) {
  assert(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= innerWidth),
    'Horizontal overflow',
  );
  assert(
    await page.evaluate(() =>
      globalThis.document.fonts.ready.then(() =>
        [...globalThis.document.fonts].some(
          (font) => font.family === 'Unbounded' && font.status === 'loaded',
        ),
      ),
    ),
    'Local Unbounded did not load',
  );
}

async function compose(page: Page, source: Page, width: number, height: number, name: string) {
  const png = await source.screenshot({ omitBackground: true });
  await page.setViewportSize({ height, width });
  await page.setContent(
    `<body style="margin:0;background:linear-gradient(120deg,#efe9b1 0 22%,#283c51 42%,#496753 100%)"><img alt="OBS Browser Source" src="data:image/png;base64,${png.toString('base64')}" style="margin:64px"></body>`,
  );
  const fitted = await source.locator('.plan-frame').boundingBox();
  const viewport = source.viewportSize();
  assert(fitted && viewport && fitted.height < viewport.height, 'Frame cropped vertically');
  assert.equal(fitted.width, viewport.width);
  await page.screenshot({ path: join(output, `${name}.png`) });
}

async function createPlan(page: Page, title: string) {
  await page.getByRole('button', { name: 'Управление списками' }).click();
  await page.getByLabel('Название нового списка').fill(title);
  await page.getByRole('button', { name: 'Создать список' }).press('Enter');
  await page.waitForFunction((value) => {
    const control = globalThis.document.querySelector<HTMLSelectElement>('#plans');
    return control?.selectedOptions[0]?.text === value;
  }, title);
}

async function addItem(
  page: Page,
  textValue: string,
  options: {
    value?: string;
    goal?: string;
    checkable?: boolean;
    done?: boolean;
    invisible?: boolean;
  } = {},
) {
  await page.getByRole('textbox', { name: 'Текст нового пункта' }).fill(textValue);
  await page.getByRole('button', { name: 'Добавить пункт' }).click();
  const edit = page.getByRole('button', { exact: true, name: `Редактировать: ${textValue}` });
  await edit.waitFor();
  if (Object.keys(options).length === 0) {
    return;
  }
  await edit.click();
  const form = page.locator('.row-editor:visible');
  if (options.value !== undefined) {
    await form.getByLabel('Число (необязательно)').fill(options.value);
  }
  if (options.goal !== undefined) {
    await form.getByLabel('Цель (необязательно)').fill(options.goal);
  }
  if (options.checkable === true) {
    await form.getByLabel('Отмечать выполнение').check();
  }
  if (options.checkable === false) {
    await form.getByLabel('Отмечать выполнение').uncheck();
  }
  if (options.done) {
    await form.getByLabel('Выполнено вручную').check();
  }
  if (options.invisible) {
    await form.getByLabel('Разрешить в эфире').uncheck();
  }
  await form.getByRole('button', { name: 'Сохранить пункт' }).click();
  await form.getByText('Есть несохранённый ввод.').waitFor({ state: 'hidden' });
  await form.getByRole('button', { name: 'Закрыть' }).click();
}

function row(page: Page, itemId: string) {
  return page.locator(`[data-item="${itemId}"]`);
}

async function compactDock(page: Page) {
  await page.setViewportSize({ height: 400, width: 320 });
  await page.evaluate(() => globalThis.scrollTo(0, 0));
  await geometry(page);
  const positions = await page
    .getByRole('button', { name: 'Увеличить число на 1' })
    .evaluateAll((buttons) =>
      buttons.slice(0, 3).map((item) => item.getBoundingClientRect().bottom),
    );
  assert.equal(positions.length, 3);
  assert(
    positions.every((bottom) => bottom <= 400 && bottom > 0),
    `Controls below dock fold: ${positions}`,
  );
  assert.equal(await page.locator('.row-editor:visible').count(), 0);
  assert.equal(
    await page
      .locator('#settings-panel, #preview-panel, #manage-panel')
      .filter({ visible: true })
      .count(),
    0,
  );
  await page.screenshot({ path: join(output, 'admin-dock-320x400.png') });
}

async function appearance(page: Page, name: string, key: string) {
  await page.locator(`#settings input[name="${name}"]`).press(key);
  await page.getByRole('button', { name: 'Сохранить оформление' }).click();
}

async function opacity(page: Page, background: string, whole: string) {
  await page.waitForFunction(
    ([bg, all]) => {
      const frame = globalThis.document.querySelector('.plan-frame');
      return (
        frame &&
        getComputedStyle(frame).opacity === all &&
        getComputedStyle(frame).getPropertyValue('--plan-background') === bg
      );
    },
    [background, whole],
  );
}

async function run(chrome: Browser) {
  const compact = await chrome.newPage({ viewport: { height: 420, width: 520 } });
  const narrow = await chrome.newPage({ viewport: { height: 520, width: 360 } });
  const phone = await chrome.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { height: 850, width: 390 },
  });
  const layout = await chrome.newPage();
  const views = [compact, narrow];
  const title = 'Вечер PUBG: проверяем новые карты с командой';
  const progress = 'Попасть в топ-10 в трёх матчах на незнакомых картах';
  const secret = 'Скрытый текст <img src=no>';
  const future = 'Завтрашняя игра';
  const waitingScreens = views.map((page) => go(page, '/overlay').then(() => collapsed(page)));
  await Promise.all(waitingScreens);
  assert.equal((await fetch(`${url}/api/admin`)).status, 200);
  assert.equal(
    (await fetch(`${url}/api/edit`, { body: '{}', headers, method: 'POST' })).status,
    400,
  );
  const font = await fetch(`${url}/unbounded-variable.woff2`);
  assert.equal(font.headers.get('Content-Type'), 'font/woff2');
  assert.equal(
    Buffer.from(await font.arrayBuffer())
      .subarray(0, 4)
      .toString(),
    'wOF2',
  );
  await go(phone, '/admin');
  await text(phone, 'На связи');
  assert.deepEqual((await event<State>('/api/admin')).frame.data?.plans, []);
  await createPlan(phone, title);
  await phone.getByRole('button', { name: 'Активировать в эфире' }).click();
  await text(phone, `В эфире: ${title}`);
  await Promise.all(views.map(collapsed));
  await addItem(phone, 'Разминка', { checkable: true, done: true });
  await addItem(phone, progress, { checkable: true, goal: '5', value: '2' });
  await addItem(phone, 'Победы', { checkable: false, value: '0' });
  await addItem(phone, secret, { invisible: true });
  await Promise.all([counters(views, '2 / 5'), counters(views, '0')]);
  assert.equal(await compact.locator('.plan-row').count(), 3);
  assert.equal(await compact.locator('.plan-row__value').first().textContent(), '');
  await createPlan(phone, future);
  await addItem(phone, 'Неактивная строка');
  await text(phone, `В эфире: ${title}`);
  const live = await bot.snapshot();
  const plan = live.plans.find((entry) => entry.id === live.active);
  const item = plan?.items.find((entry) => entry.text === progress);
  const warmup = plan?.items[0];
  assert(plan && item && warmup);
  const futurePlan = live.plans.find((entry) => entry.title === future);
  assert.equal(
    futurePlan?.items.find((entry) => entry.text === 'Неактивная строка')?.checkable,
    true,
  );
  await phone.getByLabel('Редактируемый список').selectOption(plan.id);
  await compactDock(phone);
  const initialSettings = { ...live.settings, showSummary: true, showTitle: true };
  await send(operation({ settings: initialSettings, type: 'settings' }, live.revision));
  await Promise.all(views.map((view) => text(view, 'Выполнено 1 из 2')));
  const rendered = await event<Projection>('/api/overlay');
  assert(!(rendered.body.includes(secret) || rendered.body.includes('Скрытый текст')));
  assert(!(rendered.body.includes(future) || rendered.body.includes('Неактивная строка')));
  assert(!(rendered.body.includes('applied') || rendered.body.includes('planId')));
  const node = await compact.locator(`[data-id="${item.id}"]`).elementHandle();
  assert(node);
  await row(phone, item.id).getByRole('button', { name: 'Увеличить число на 1' }).click();
  await counters(views, '3 / 5');
  assert(
    await node.evaluate((value) => {
      const number = value.querySelector('.plan-row__number')?.textContent?.trim() ?? '';
      const goal = value.querySelector('.plan-row__goal')?.textContent?.replaceAll(' ', '') ?? '';
      return value.isConnected && number === '3' && goal === 'из5';
    }),
  );
  await row(phone, warmup.id).getByRole('button', { name: 'Снять отметку выполнения' }).click();
  await Promise.all(views.map((view) => text(view, 'Выполнено 0 из 2')));

  // Keyboard ordering, focus visibility and mobile widths on the actual admin URL.
  await row(phone, item.id)
    .getByRole('button', { name: `Редактировать: ${progress}` })
    .press('Enter');
  await row(phone, item.id).getByRole('button', { name: 'Выше' }).focus();
  await phone.keyboard.press('Enter');
  await compact.waitForFunction(
    (id) => globalThis.document.querySelector('.plan-row')?.getAttribute('data-id') === id,
    item.id,
  );
  await row(phone, item.id).getByRole('button', { name: 'Закрыть' }).click();
  const mobileSize = (width: number) =>
    phone.setViewportSize({ height: 850, width }).then(() => geometry(phone));
  await mobileSize(320);
  await mobileSize(540);
  await mobileSize(390);
  await phone.setViewportSize({ height: 850, width: 390 });
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.screenshot({ fullPage: true, path: join(output, 'admin-390.png') });
  await Promise.all(views.map(geometry));
  await phone.getByRole('button', { exact: true, name: 'Настройки' }).click();
  await appearance(phone, 'background', 'End');
  await opacity(compact, '1', '1');
  await appearance(phone, 'background', 'Home');
  await opacity(compact, '0', '1');
  await appearance(phone, 'background', 'ArrowRight');
  await opacity(compact, '0.1', '1');
  await appearance(phone, 'opacity', 'Home');
  await opacity(compact, '0.1', '0');
  await appearance(phone, 'opacity', 'ArrowRight');
  await opacity(compact, '0.1', '0.1');
  await appearance(phone, 'opacity', 'End');
  await opacity(compact, '0.1', '1');
  await compose(layout, compact, 1920, 1080, 'horizontal-compact');
  await compose(layout, compact, 1080, 1920, 'vertical-compact');
  await compose(layout, narrow, 1080, 1920, 'vertical-narrow');
  await phone.getByRole('button', { exact: true, name: 'Настройки' }).click();
  console.log(
    'Chromium: mobile 320/390/540, keyboard, both OBS viewports, font, zero, summary and opacities.',
  );

  const delta: Edit = { delta: 1, itemId: item.id, planId: plan.id, type: 'delta' };
  const before = await bot.snapshot();
  const first = operation(delta, before.revision);
  const second = operation(delta, before.revision);
  await Promise.all([send(first), send(second)]);
  await send(first);
  await counters(views, '5 / 5');
  assert.equal((await bot.snapshot()).revision, before.revision + 2);
  const expired = { ...operation(delta, 0), operationAt: Date.now() - OPERATION_WINDOW - 10 };
  assert.equal((await send(expired, 409)).code, 'expired');
  const invalid = operation(
    { fields: { goal: 0 }, itemId: item.id, planId: plan.id, type: 'editItem' },
    (await bot.snapshot()).revision,
  );
  assert.equal((await send(invalid, 400)).code, 'invalid');
  const deleteActive = operation(
    { planId: plan.id, type: 'deletePlan' },
    (await bot.snapshot()).revision,
  );
  assert.equal((await send(deleteActive, 400)).code, 'invalid');
  const newText = 'Сохранённый черновик при конфликте';
  await row(phone, item.id)
    .getByRole('button', { name: `Редактировать: ${progress}` })
    .click();
  await row(phone, item.id).getByLabel('Текст пункта').fill(newText);
  await bot.staleOnce();
  assert((await bot.direct(operation(delta, 0))).ok);
  await counters(views, '6 / 5');
  await row(phone, item.id).getByRole('button', { name: 'Сохранить пункт' }).click();
  await row(phone, item.id)
    .getByRole('alert')
    .filter({ hasText: 'План изменился. Проверьте актуальные данные перед сохранением черновика.' })
    .waitFor();
  assert.equal(await row(phone, item.id).getByLabel('Текст пункта').inputValue(), newText);
  await row(phone, item.id).getByRole('button', { name: 'Сверить и перенести черновик' }).click();
  await row(phone, item.id).getByRole('button', { name: 'Сохранить пункт' }).click();
  await Promise.all(views.map((view) => text(view, newText)));

  bot.dropNextReply();
  await row(phone, item.id).getByRole('button', { name: 'Увеличить число на 1' }).click();
  await counters(views, '7 / 5');
  await row(phone, item.id)
    .getByRole('button', { name: 'Запросить подтверждение повторно' })
    .click({ timeout: 10_000 });
  assert.equal(
    (await bot.snapshot()).plans.find((entry) => entry.id === plan.id)?.items[0]?.value,
    7,
  );
  assert.equal(bot.failure, undefined);
  console.log(
    'Action (C# on fake CPH): simultaneous +1, deduplication, limits, direct push, conflict/rebase, timeout retry.',
  );

  await checkPaging(phone, compact, narrow, plan.id);
  const prior = await bot.snapshot();
  const priorText = await compact.locator('.plan-frame').textContent();
  await bot.stop();
  await text(phone, 'Streamer.bot недоступен. Показывается последний подтверждённый кадр.');
  assert.equal(await compact.locator('.plan-frame').textContent(), priorText);
  const reopened = await chrome.newPage();
  await go(reopened, '/overlay');
  await collapsed(reopened);
  bot = fakeBot(harness, documentPath, bot.port, testPassword);
  await text(phone, 'На связи');
  assert.equal((await bot.snapshot()).revision, prior.revision);
  await reopened.locator('.plan-row').first().waitFor();
  await reopened.close();

  await gateway?.stop();
  gateway = undefined;
  assert((await bot.direct(operation(delta, 0))).ok);
  const whileStopped = await bot.snapshot();
  gateway = await startGateway();
  await counters(views, '8 / 5');
  await text(phone, 'На связи');
  assert.equal((await event<State>('/api/admin')).frame.data?.revision, whileStopped.revision);
  await send(first);
  assert.equal((await bot.snapshot()).revision, whileStopped.revision);
  const exact = {
    fields: { done: true, value: 0 },
    itemId: item.id,
    planId: plan.id,
    type: 'editItem',
  } as const;
  assert((await bot.direct(operation(exact, whileStopped.revision))).ok);
  await counters(views, '0 / 5');
  await text(phone, 'Выполнено 1 из 2');

  const valid = await readFile(documentPath, 'utf8');
  async function rejectInvalidStored(raw: string, expected: string) {
    await writeFile(documentPath, raw);
    assert.equal((await bot.reading())?.code, expected);
    assert.equal((await bot.direct(operation(delta, 0))).ok, false);
    assert.equal(await readFile(documentPath, 'utf8'), raw);
  }
  await rejectInvalidStored('{', 'storage');
  await rejectInvalidStored(valid.replace('"schema":1', '"schema":2'), 'schema');
  await writeFile(documentPath, valid);
  const demo = await chrome.newPage();
  await go(demo, '/admin?demo=1');
  await text(demo, 'Демо · данные только во вкладке');
  const demoRow = demo.locator('.row').filter({ hasText: 'Победы' }).first();
  await demoRow.getByRole('button', { name: 'Отметить выполнение' }).click();
  await demoRow.getByRole('button', { name: 'Снять отметку выполнения' }).waitFor();
  assert.equal(await demoRow.getAttribute('data-done'), 'true');
  await demo.getByRole('button', { exact: true, name: 'Кадр' }).click();
  await text(demo, 'Выполнено 2 из 3');
  await go(demo, '/overlay?demo=1');
  await counters([demo], '2 / 5');
  await demo.waitForTimeout(400);
  const topBox = await demo.locator('.plan-frame').boundingBox();
  assert(topBox && Math.abs(topBox.y) < 1, 'Default anchor is not top');
  await go(demo, '/overlay?demo=1&anchor=bottom');
  await demo.locator('.plan-row').first().waitFor();
  await demo.waitForTimeout(400);
  const bottomGap = await demo.locator('.plan-frame').evaluate((frame) => {
    const rect = frame.getBoundingClientRect();
    return Math.abs(rect.bottom - innerHeight);
  });
  assert(bottomGap <= 1, 'Bottom anchor is not applied');
  await go(demo, '/overlay?demo=1');
  await demo.setViewportSize({ height: 200, width: 520 });
  await demo.waitForTimeout(400);
  const clipped = await demo.locator('.plan-frame').evaluate((frame) => {
    const list = frame.querySelector('.plan-rows');
    return {
      animations: list?.getAnimations().length ?? 0,
      height: frame.getBoundingClientRect().height,
      limit: innerHeight,
    };
  });
  assert(clipped.height <= clipped.limit + 1, 'Source height is not respected');
  assert(clipped.animations > 0, 'Overflow does not animate');
  await demo.setViewportSize({ height: 520, width: 360 });
  await demo.waitForTimeout(200);
  console.log(
    'SSE: reconnect after bot and gateway restart, last frame while offline, C# persistence and corrupt/unknown schema safety.',
  );
  await expectTakeover();
}

async function checkPaging(phone: Page, compact: Page, narrow: Page, planId: string) {
  const selected = await bot.snapshot();
  const plan = selected.plans.find(({ id }) => id === planId);
  assert(plan);
  // Many rows, no fixed slots. Page the last one into view, then delete it on that page.
  let { revision } = selected;
  for (let index = 1; index <= 24; index += 1) {
    const extra = {
      checkable: false,
      done: false,
      goal: null,
      id: newId(),
      text: `Длинный список: пункт ${index}`,
      value: null,
      visible: true,
    };
    // biome-ignore lint/performance/noAwaitInLoops: Each edit requires the previous confirmed revision.
    ({ revision } = await send(operation({ item: extra, planId, type: 'addItem' }, revision)));
  }
  const settings = { ...selected.settings, auto: false, interval: 3, pageSize: 3 };
  await send(operation({ settings, type: 'settings' }, revision));
  await phone.getByRole('button', { exact: true, name: 'Кадр' }).click();
  await text(phone, 'Страница 1 из 9');
  await phone.getByRole('button', { name: 'Назад' }).click();
  await text(phone, 'Страница 9 из 9');
  await Promise.all([
    text(compact, 'Длинный список: пункт 24'),
    text(narrow, 'Длинный список: пункт 24'),
  ]);
  const current = await bot.snapshot();
  assert.equal(current.plans.find((entry) => entry.id === planId)?.items.length, 28);
  ({ revision } = current);
  for (const item of current.plans.find((entry) => entry.id === planId)?.items.slice(-3) ?? []) {
    // biome-ignore lint/performance/noAwaitInLoops: Each deletion must use the latest revision.
    ({ revision } = await send(
      operation({ itemId: item.id, planId, type: 'deleteItem' }, revision),
    ));
  }
  await text(phone, 'Страница 8 из 8');
  const clamped = await bot.snapshot();
  await send(
    operation({ settings: { ...settings, auto: true }, type: 'settings' }, clamped.revision),
  );
  await text(phone, 'Страница 1 из 8');
  await go(narrow, '/overlay'); // reopen mid-cycle, not at the time the first overlay connected
  await counters([compact, narrow], '7 / 5');
  const automatic = await bot.snapshot();
  const before = bot.mutations;
  await text(phone, 'Страница 2 из 8');
  await Promise.all([
    text(compact, 'Длинный список: пункт 1'),
    text(narrow, 'Длинный список: пункт 1'),
  ]);
  assert.equal(bot.mutations, before);
  assert.equal((await bot.snapshot()).revision, automatic.revision);
  const inactive = operation({ planId: null, type: 'activate' }, automatic.revision);
  await send(inactive);
  await Promise.all([collapsed(compact), collapsed(narrow)]);
  const state = await bot.snapshot();
  await send(operation({ planId, type: 'activate' }, state.revision));
  const active = await bot.snapshot();
  await send(operation({ settings, type: 'settings' }, active.revision));
  await counters([compact, narrow], '7 / 5');
  console.log(
    'Pagination: 27 visible items, manual wrap, clamping, shared auto phase on reopen, no action writes on ticks.',
  );
}

try {
  await mkdir(output, { recursive: true });
  gateway = await startGateway();
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || chromium.executablePath(),
  });
  await run(browser);
  console.log('PASS: unpacked Windows standalone from unrelated cwd with empty PATH.');
} finally {
  await browser?.close();
  await gateway?.stop();
  await bot.stop();
  await rm(temporary, { force: true, recursive: true });
}
