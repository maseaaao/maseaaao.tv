export const API_VERSION = 1;
export const ACTION_ID = 'df3bc689-8fa9-4afc-938e-7262d057f802';
export const ACTION_NAME = 'STREAM PLAN | API';
export const CODE_EVENT = 'stream-plan.api.v1';
export const OPERATION_WINDOW = 600_000;
export const MAX_VALUE = 999_999;

export interface Item {
  checkable: boolean;
  done: boolean;
  goal: number | null;
  id: string;
  text: string;
  value: number | null;
  visible: boolean;
}

export interface Plan {
  id: string;
  items: Item[];
  title: string;
}

export interface Settings {
  auto: boolean;
  background: number;
  completed: 'strike' | 'plain' | 'hide';
  interval: number;
  opacity: number;
  pageSize: number;
  showSummary: boolean;
  showTitle: boolean;
}

interface Phase {
  at: number;
  page: number;
}

export interface State {
  active: string | null;
  phase: Phase;
  plans: Plan[];
  revision: number;
  schema: 1;
  settings: Settings;
}

export interface Projection {
  phase: Phase;
  revision: number;
  rows: {
    counter: string;
    goal: number | null;
    id: string;
    number: string;
    struck: boolean;
    text: string;
  }[];
  settings: Pick<Settings, 'auto' | 'background' | 'interval' | 'opacity' | 'pageSize'>;
  summary: string | null;
  title: string | null;
}

export type Edit =
  | { type: 'createPlan'; planId: string; title: string }
  | { type: 'renamePlan'; planId: string; title: string }
  | { type: 'deletePlan'; planId: string }
  | { type: 'activate'; planId: string | null }
  | { type: 'addItem'; planId: string; item: Item }
  | { type: 'editItem'; planId: string; itemId: string; fields: Partial<Omit<Item, 'id'>> }
  | { type: 'deleteItem'; planId: string; itemId: string }
  | { type: 'order'; planId: string; itemId: string; step: -1 | 1 }
  | { type: 'delta'; planId: string; itemId: string; delta: number }
  | { type: 'settings'; settings: Settings }
  | { type: 'page'; step: -1 | 1 };

export interface Operation {
  baseRevision: number;
  edit: Edit;
  operationAt: number;
  operationId: string;
}

export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// randomUUID is unavailable on ordinary LAN HTTP; getRandomValues also works there.
export function newId(): string {
  const raw = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

export function project(state: State): Projection {
  const plan = state.plans.find((entry) => entry.id === state.active);
  const { settings } = state;
  const visible = plan?.items.filter((item) => item.visible) ?? [];
  const tasks = visible.filter((item) => item.checkable);
  const rows = visible
    .filter((item) => !(item.done && settings.completed === 'hide'))
    .map((item) => ({
      counter:
        item.goal === null ? String(item.value ?? '') : `${item.value ?? '—'} / ${item.goal}`,
      goal: item.goal,
      id: item.id,
      number: item.value === null ? '' : String(item.value),
      struck: item.done && settings.completed === 'strike',
      text: item.text,
    }));
  return {
    phase: state.phase,
    revision: state.revision,
    rows,
    settings: {
      auto: settings.auto,
      background: settings.background,
      interval: settings.interval,
      opacity: settings.opacity,
      pageSize: settings.pageSize,
    },
    summary:
      rows.length && settings.showSummary
        ? `Выполнено ${tasks.filter((item) => item.done).length} из ${tasks.length}`
        : null,
    title: rows.length && settings.showTitle ? (plan?.title ?? null) : null,
  };
}

export function pageAt(view: Projection, now: number) {
  const { pageSize, auto, interval } = view.settings;
  const count = Math.ceil(view.rows.length / pageSize);
  const duration = interval * 1000;
  const elapsed = Math.max(0, now - view.phase.at);
  const ticks = auto && count > 1 ? Math.floor(elapsed / duration) : 0;
  const index = count ? (Math.min(view.phase.page, count - 1) + ticks) % count : 0;
  return {
    count,
    index,
    next: auto && count > 1 ? view.phase.at + (ticks + 1) * duration : null,
    rows: view.rows.slice(index * pageSize, (index + 1) * pageSize),
  };
}
