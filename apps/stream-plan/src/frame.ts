import { type Projection, pageAt } from './model';

interface RowNodes {
  goal: HTMLElement;
  li: HTMLLIElement;
  number: HTMLElement;
  text: HTMLElement;
}

// A gateway built before the split counter still sends only `counter`.
type WireRow = Projection['rows'][number] & { goal?: number | null; number?: string };

function counterParts(item: WireRow) {
  const [head = '', tail] = item.counter.split(' / ');
  const hasGoal = tail !== undefined;
  const parsed = hasGoal ? Number(tail) : null;
  const value = head === '—' ? '' : head;
  return {
    goal: item.goal ?? (parsed !== null && Number.isFinite(parsed) ? parsed : null),
    number: item.number ?? (hasGoal ? value : item.counter),
  };
}

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Preserve existing nodes and update only text/attributes on counter changes.
export function createFrame(root: HTMLElement, onPage?: (page: ReturnType<typeof pageAt>) => void) {
  const frame = document.createElement('section');
  const title = document.createElement('h2');
  const viewport = document.createElement('div');
  const list = document.createElement('ul');
  const summary = document.createElement('p');
  frame.className = 'plan-frame';
  title.className = 'plan-title';
  viewport.className = 'plan-viewport';
  list.className = 'plan-rows';
  summary.className = 'plan-summary';
  viewport.append(list);
  frame.append(title, viewport, summary);
  root.append(frame);
  frame.hidden = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nodes = new Map<string, RowNodes>();
  let latest: Projection | null = null;
  let clock = Date.now;
  let pageIndex = -1;
  let scroll: Animation | undefined;
  let wasHidden: boolean | 'until-found' = true;
  let layout = '';

  function text(node: HTMLElement, value: string | null) {
    const next = value ?? '';
    if (node.textContent !== next) {
      node.textContent = next;
    }
    node.hidden = next === '';
  }

  function row(id: string): RowNodes {
    const existing = nodes.get(id);
    if (existing) {
      return existing;
    }
    const li = document.createElement('li');
    const label = document.createElement('span');
    const value = document.createElement('span');
    const number = document.createElement('b');
    const goal = document.createElement('span');
    li.className = 'plan-row';
    li.dataset.id = id;
    label.className = 'plan-row__text';
    value.className = 'plan-row__value';
    number.className = 'plan-row__number';
    goal.className = 'plan-row__goal';
    value.append(number, goal);
    li.append(label, value);
    return { goal, li, number, text: label };
  }

  function applyRow(parts: RowNodes, item: WireRow) {
    const { goal, number } = counterParts(item);
    parts.li.dataset.struck = String(item.struck);
    text(parts.text, item.text);
    text(parts.number, number);
    let goalText = '';
    if (goal !== null) {
      goalText = number === '' ? String(goal) : `из ${goal}`;
    }
    text(parts.goal, goalText);
  }

  function bump(parts: RowNodes, value: string) {
    const before = parts.number.dataset.value;
    parts.number.dataset.value = value;
    if (before === undefined || before === value || reducedMotion()) {
      return;
    }
    parts.number.animate(
      [
        { transform: 'scale(1)' },
        { offset: 0.35, transform: 'scale(1.14)' },
        { transform: 'scale(1)' },
      ],
      { duration: 333, easing: 'cubic-bezier(0.2, 1.22, 0.36, 1)' },
    );
  }

  function chromeHeight(style: CSSStyleDeclaration, gap: number) {
    const visible = [title, viewport, summary].filter((node) => !node.hidden);
    return (
      (Number.parseFloat(style.paddingTop) || 0) +
      (Number.parseFloat(style.paddingBottom) || 0) +
      gap * Math.max(0, visible.length - 1) +
      (title.hidden ? 0 : title.offsetHeight) +
      (summary.hidden ? 0 : summary.offsetHeight)
    );
  }

  /** Keep the widget inside its height cap; pan the rows when they still overflow. */
  function layoutFrame() {
    scroll?.cancel();
    scroll = undefined;
    viewport.style.maxHeight = '';
    if (frame.hidden) {
      frame.dataset.clipped = 'false';
      return;
    }
    const style = getComputedStyle(frame);
    const limit = Number.parseFloat(style.maxHeight);
    if (!Number.isFinite(limit)) {
      frame.dataset.clipped = 'false';
      return;
    }
    const available = Math.max(
      0,
      limit - chromeHeight(style, Number.parseFloat(style.rowGap) || 0),
    );
    viewport.style.maxHeight = `${available}px`;
    const overflow = list.scrollHeight - available;
    frame.dataset.clipped = String(overflow > 6);
    if (overflow <= 6 || available < 40 || reducedMotion()) {
      return;
    }
    const travel = Math.min(overflow, list.scrollHeight - 24);
    scroll = list.animate(
      [
        { transform: 'translateY(0)' },
        { offset: 0.42, transform: `translateY(-${travel}px)` },
        { offset: 0.58, transform: `translateY(-${travel}px)` },
        { transform: 'translateY(0)' },
      ],
      {
        duration: Math.min(90_000, Math.max(10_000, travel * 90)),
        easing: 'ease-in-out',
        iterations: Number.POSITIVE_INFINITY,
      },
    );
  }

  function renderRows(rows: Projection['rows']) {
    const seen = new Map<string, RowNodes>();
    let cursor = list.firstElementChild;
    for (const item of rows) {
      const parts = row(item.id);
      applyRow(parts, item);
      bump(parts, counterParts(item).number);
      if (cursor !== parts.li) {
        list.insertBefore(parts.li, cursor);
      }
      cursor = parts.li.nextElementSibling;
      seen.set(item.id, parts);
    }
    for (const [id, parts] of nodes) {
      if (!seen.has(id)) {
        parts.li.remove();
      }
    }
    nodes = seen;
  }

  function animatePage(page: ReturnType<typeof pageAt>) {
    const moving = pageIndex !== -1 && page.index !== pageIndex && page.rows.length > 0;
    if (moving && !reducedMotion()) {
      viewport.animate(
        [
          { opacity: 0, transform: 'translateY(6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 250, easing: 'cubic-bezier(0, 0, 0, 1)' },
      );
    }
    pageIndex = page.index;
    if (wasHidden && !frame.hidden && !reducedMotion()) {
      frame.animate(
        [
          { opacity: 0, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 250, easing: 'cubic-bezier(0, 0, 0, 1)' },
      );
    }
    wasHidden = frame.hidden;
  }

  function paint() {
    clearTimeout(timer);
    if (!latest) {
      return;
    }
    const now = clock();
    const page = pageAt(latest, now);
    const { background, opacity } = latest.settings;
    frame.hidden = page.rows.length === 0;
    frame.dataset.surface = background >= 40 ? 'card' : 'float';
    frame.style.setProperty('--plan-background', String(background / 100));
    frame.style.setProperty('--plan-opacity', String(opacity / 100));
    text(title, latest.title);
    text(summary, latest.summary);
    renderRows(page.rows);
    const nextLayout = `${page.index}/${page.count}|${latest.title ?? ''}|${latest.summary ?? ''}|${page.rows.map((item) => item.text).join('|')}`;
    animatePage(page);
    if (nextLayout !== layout) {
      layout = nextLayout;
      layoutFrame();
    }
    onPage?.(page);
    if (page.next !== null) {
      timer = setTimeout(paint, Math.max(1, page.next - clock()));
    }
  }

  // OBS resizes the Browser Source window: re-fit immediately, without waiting for a snapshot.
  globalThis.addEventListener('resize', () => {
    layout = '';
    layoutFrame();
  });

  return {
    freeze() {
      clearTimeout(timer);
      scroll?.cancel();
      scroll = undefined;
    },
    show(view: Projection, now: () => number) {
      if (latest && view.revision < latest.revision) {
        return;
      }
      latest = view;
      clock = now;
      paint();
    },
  };
}
