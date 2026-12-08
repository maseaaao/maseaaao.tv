import { type Edit, type Item, pageAt, project, type State } from './model';

const planId = '10aee552-3312-421d-b05f-aa99eb6b625c';

export function emptyState(): State {
  return {
    active: null,
    phase: { at: 0, page: 0 },
    plans: [],
    revision: 0,
    schema: 1,
    settings: {
      auto: false,
      background: 0,
      completed: 'strike',
      interval: 8,
      opacity: 100,
      pageSize: 5,
      showSummary: false,
      showTitle: false,
    },
  };
}

export function createDemo(): State {
  const state = emptyState();
  const rows = [
    { checkable: true, done: true, text: 'Разминка' },
    {
      checkable: true,
      goal: 5,
      text: 'Попасть в топ-10 в трёх матчах на незнакомых картах',
      value: 2,
    },
    { text: 'Победы', value: 0 },
    { text: 'Выбрать карту для следующей игры', visible: false },
  ];
  state.active = planId;
  state.plans.push({
    id: planId,
    items: rows.map((row, index) => ({
      checkable: row.checkable ?? false,
      done: row.done ?? false,
      goal: row.goal ?? null,
      id: `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`,
      text: row.text,
      value: row.value ?? null,
      visible: row.visible ?? true,
    })),
    title: 'Вечер PUBG: проверяем новые карты с командой',
  });
  state.settings.showTitle = true;
  state.settings.showSummary = true;
  state.settings.background = 60;
  return state;
}

export function editDemo(state: State, edit: Edit, now: number): State {
  const next = structuredClone(state);
  const before = pageAt(project(state), now);
  apply(next, edit);
  const after = pageAt(project(next), now);
  if (next.active !== state.active) {
    next.phase = { at: now, page: 0 };
  } else if (edit.type === 'page' && after.count > 1) {
    next.phase = { at: now, page: (before.index + edit.step + after.count) % after.count };
  } else if (
    before.count !== after.count ||
    (['pageSize', 'auto', 'interval'] as const).some(
      (key) => state.settings[key] !== next.settings[key],
    )
  ) {
    next.phase = { at: now, page: Math.max(0, Math.min(before.index, after.count - 1)) };
  }
  next.revision += 1;
  return next;
}

function apply(state: State, edit: Edit) {
  switch (edit.type) {
    case 'settings':
      state.settings = edit.settings;
      return;
    case 'activate':
      state.active = edit.planId;
      return;
    case 'createPlan':
      state.plans.push({ id: edit.planId, items: [], title: edit.title });
      return;
    case 'deletePlan':
      if (state.active !== edit.planId) {
        state.plans = state.plans.filter(({ id }) => id !== edit.planId);
      }
      return;
    case 'page':
      return;
    default:
      updatePlan(state, edit);
  }
}

function updatePlan(
  state: State,
  edit: Extract<Edit, { itemId: string } | { type: 'renamePlan' | 'addItem' }>,
) {
  const plan = state.plans.find(({ id }) => id === edit.planId);
  if (!plan) {
    return;
  }
  if (edit.type === 'renamePlan') {
    plan.title = edit.title;
    return;
  }
  if (edit.type === 'addItem') {
    plan.items.push(edit.item);
    return;
  }
  const index = plan.items.findIndex(({ id }) => id === edit.itemId);
  const item = plan.items[index];
  if (item) {
    updateItem(plan.items, item, index, edit);
  }
}

function updateItem(
  items: Item[],
  item: Item,
  index: number,
  edit: Extract<Edit, { itemId: string }>,
) {
  switch (edit.type) {
    case 'editItem':
      Object.assign(item, edit.fields);
      break;
    case 'deleteItem':
      items.splice(index, 1);
      break;
    case 'order':
      items.splice(index, 1);
      items.splice(index + edit.step, 0, item);
      break;
    case 'delta':
      item.value = (item.value ?? 0) + edit.delta;
      break;
    default:
      throw new Error(`Неизвестная команда демо: ${edit satisfies never}`);
  }
}
