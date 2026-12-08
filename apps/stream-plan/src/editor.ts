import {
  button,
  Draft,
  element,
  field,
  itemFields,
  readItem,
  readSettings,
  settingsFields,
  textInput,
} from './forms';
import { createFrame } from './frame';
import { type Edit, type Item, newId, type Plan, project, type State } from './model';

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>(`#${id}`);
  if (!node) {
    throw new Error(`Нет элемента ${id}.`);
  }
  return node;
}

type Submit = (
  edit: Edit,
  base: number,
  confirmed?: () => void,
  failed?: () => void,
  feedback?: HTMLElement,
) => void;
type Save = (event: SubmitEvent) => void;
const panels = ['manage', 'preview', 'settings'] as const;
type Panel = (typeof panels)[number];

function feedbackBox() {
  const box = element('div', 'feedback');
  box.hidden = true;
  return box;
}

function removeButton(label: string, run: () => void) {
  const options = element('div', 'actions');
  const confirm = button('Подтвердить', () => {
    close();
    run();
  });
  const start = button(label, () => {
    start.hidden = true;
    confirm.hidden = false;
    cancel.hidden = false;
    confirm.focus();
  });
  function close() {
    start.hidden = false;
    confirm.hidden = true;
    cancel.hidden = true;
    start.focus();
  }
  const cancel = button('Отмена', close);
  confirm.hidden = true;
  cancel.hidden = true;
  options.append(start, confirm, cancel);
  return options;
}

function dockPanels() {
  let open: Panel | null = null;
  function show(panel: Panel | null) {
    open = panel;
    for (const id of panels) {
      byId(`${id}-panel`).hidden = id !== open;
      byId(`${id}-toggle`).setAttribute('aria-expanded', String(id === open));
    }
  }
  for (const id of panels) {
    byId(`${id}-toggle`).addEventListener('click', () => show(id === open ? null : id));
  }
  return show;
}

function draftSubmit<T extends object>(
  draft: Draft<T>,
  submit: Submit,
  edit: () => Edit | null,
  feedback: HTMLElement,
): Save {
  return (event) => {
    event.preventDefault();
    if (draft.busy) {
      return;
    }
    const operation = edit();
    if (!operation) {
      return;
    }
    const values = draft.read(draft.form);
    draft.busy = true;
    submit(
      operation,
      draft.baseRevision,
      () => draft.confirmed(values),
      () => {
        draft.busy = false;
      },
      feedback,
    );
  };
}

function createItemEditor(
  planId: string,
  itemId: string,
  submit: Submit,
  state: () => State,
  toggle: (id: string) => void,
) {
  const card = element('li', 'row');
  card.dataset.item = itemId;
  const line = element('div', 'row-line');
  const feedback = feedbackBox();
  const form = element('form', 'row-editor flow');
  form.hidden = true;
  form.id = `edit-${itemId}`;
  itemFields(form);
  const save = button('Сохранить пункт', undefined, true);
  const close = button('Закрыть', () => {
    toggle(itemId);
    title.focus();
  });
  const formActions = element('div', 'actions');
  formActions.append(save, close);
  form.append(formActions);
  const draft = new Draft(form, readItem);
  form.addEventListener(
    'submit',
    draftSubmit(
      draft,
      submit,
      () => {
        const fields = draft.changes;
        return Object.keys(fields).length ? { fields, itemId, planId, type: 'editItem' } : null;
      },
      feedback,
    ),
  );
  const title = button('', () => toggle(itemId));
  const label = element('span');
  title.classList.add('row-title');
  title.setAttribute('aria-controls', form.id);
  title.setAttribute('aria-expanded', 'false');
  title.append(label);
  const counter = element('div', 'counter');
  const display = element('output');
  const number = element('span');
  const goal = element('span', 'goal');
  display.setAttribute('aria-label', 'Сохранённое число');
  display.append(number, goal);
  const quickFlag = (fieldName: 'done' | 'visible', glyph: string, name: string) => {
    const control = button(glyph, () => {
      const current = state();
      const live = current.plans
        .find(({ id }) => id === planId)
        ?.items.find(({ id }) => id === itemId);
      if (live) {
        const next = !live[fieldName];
        const fields =
          fieldName === 'done'
            ? { done: next, ...(next ? { checkable: true } : {}) }
            : { visible: next };
        submit(
          { fields, itemId, planId, type: 'editItem' },
          current.revision,
          undefined,
          undefined,
          feedback,
        );
      }
    });
    control.classList.add('square');
    control.setAttribute('aria-label', name);
    control.title = name;
    return control;
  };
  const visible = quickFlag('visible', '◉', 'Разрешить в эфире');
  const done = quickFlag('done', '✓', 'Отметить выполнение');
  const delta = (value: number) =>
    submit(
      { delta: value, itemId, planId, type: 'delta' },
      state().revision,
      undefined,
      undefined,
      feedback,
    );
  const minus = button('−', () => delta(-1));
  minus.setAttribute('aria-label', 'Уменьшить число на 1');
  const plus = button('+', () => delta(1));
  plus.setAttribute('aria-label', 'Увеличить число на 1');
  minus.classList.add('square');
  plus.classList.add('square');
  counter.append(minus, display, plus);
  const order = (step: -1 | 1) =>
    submit(
      { itemId, planId, step, type: 'order' },
      state().revision,
      undefined,
      undefined,
      feedback,
    );
  const up = button('Выше', () => order(-1));
  const down = button('Ниже', () => order(1));
  const remove = removeButton('Удалить пункт', () =>
    submit(
      { itemId, planId, type: 'deleteItem' },
      state().revision,
      undefined,
      undefined,
      feedback,
    ),
  );
  const actions = element('div', 'actions');
  actions.append(up, down, remove);
  const details = element('details', 'hint');
  details.append(element('summary', '', 'ID пункта для Stream Deck'), element('code', '', itemId));
  form.append(actions, details);
  line.append(visible, done, title, counter);
  card.append(line, feedback, form);
  return {
    card,
    draft,
    expand(open: boolean) {
      form.hidden = !open;
      title.setAttribute('aria-expanded', String(open));
    },
    update(item: Item | undefined, index = 0, total = 0) {
      const {
        text,
        value,
        goal: target,
        visible: inFrame,
        done: completed,
      } = item ?? {
        checkable: false,
        done: false,
        goal: null,
        text: 'Пункт удалён · черновик',
        value: null,
        visible: false,
      };
      label.textContent = text;
      title.title = text;
      title.setAttribute('aria-label', `Редактировать: ${text}`);
      title.dataset.draft = String(draft.dirty);
      card.dataset.visible = String(inFrame);
      card.dataset.done = String(completed);
      visible.textContent = inFrame ? '◉' : '⊘';
      visible.setAttribute('aria-pressed', String(inFrame));
      visible.setAttribute('aria-label', inFrame ? 'Убрать из эфира' : 'Разрешить в эфире');
      visible.disabled = !item;
      done.disabled = !item;
      done.setAttribute('aria-pressed', String(completed));
      done.setAttribute(
        'aria-label',
        completed ? 'Снять отметку выполнения' : 'Отметить выполнение',
      );
      done.title = completed ? 'Снять отметку выполнения' : 'Отметить выполнение';
      counter.hidden = !item;
      number.textContent = value === null ? '' : String(value);
      number.hidden = value === null;
      let goalText = '';
      if (target !== null) {
        goalText = value === null ? String(target) : `из ${target}`;
      }
      goal.textContent = goalText;
      display.hidden = value === null && target === null;
      save.disabled = !item;
      actions.hidden = !item;
      if (item) {
        const { id: _, ...values } = item;
        draft.receive(values, state().revision);
      }
      up.setAttribute('aria-disabled', String(index === 0));
      down.setAttribute('aria-disabled', String(index === total - 1));
    },
  };
}

function createPlanEditor(
  planId: string,
  submit: Submit,
  state: () => State,
  manageFeedback: HTMLElement,
) {
  const root = element('div');
  const tools = element('div', 'flow');
  const rename = element('form', 'flow');
  rename.append(field('Название списка', textInput('title', 100)));
  const renameButton = button('Сохранить название');
  rename.append(renameButton);
  const titleDraft = new Draft(rename, (form) => ({
    title: String(new FormData(form).get('title')).trim(),
  }));
  rename.addEventListener(
    'submit',
    draftSubmit(
      titleDraft,
      submit,
      () =>
        titleDraft.changes.title
          ? { planId, title: titleDraft.changes.title, type: 'renamePlan' }
          : null,
      manageFeedback,
    ),
  );
  const remove = removeButton('Удалить список', () =>
    submit({ planId, type: 'deletePlan' }, state().revision, undefined, undefined, manageFeedback),
  );
  const activeHelp = element(
    'p',
    'hint',
    'Чтобы удалить активный список, сначала снимите его с эфира.',
  );
  const details = element('details', 'hint');
  details.append(element('summary', '', 'ID списка для Stream Deck'), element('code', '', planId));
  const list = element('ol', 'items');
  const editors = new Map<string, ReturnType<typeof createItemEditor>>();
  let expanded: string | null = null;
  const add = element('form', 'quick-add');
  const input = textInput('text', 500);
  input.setAttribute('aria-label', 'Текст нового пункта');
  input.classList.add('field-input__control');
  input.placeholder = 'Новый пункт…';
  const addButton = button('Добавить пункт', undefined, true);
  // New rows are tasks by default; counter-only rows can opt out in the item form.
  const empty = { checkable: true, done: false, goal: null, text: '', value: null, visible: true };
  add.append(input, addButton);
  const addFeedback = feedbackBox();
  add.append(addFeedback);
  const addDraft = new Draft(add, (form) => ({
    text: String(new FormData(form).get('text')).trim(),
  }));
  add.addEventListener(
    'submit',
    draftSubmit(
      addDraft,
      submit,
      () => {
        const { text } = addDraft.read(add);
        return text ? { item: { ...empty, id: newId(), text }, planId, type: 'addItem' } : null;
      },
      addFeedback,
    ),
  );
  const emptyList = element('p', 'surface hint', 'Здесь появятся пункты списка.');
  tools.append(rename, remove, activeHelp, details);
  root.append(add, list, emptyList);

  function toggle(id: string) {
    if (expanded) {
      editors.get(expanded)?.expand(false);
    }
    expanded = expanded === id ? null : id;
    editors.get(id)?.expand(expanded === id);
  }

  function removeMissing(seen: Set<string>) {
    for (const [id, editor] of editors) {
      if (seen.has(id)) {
        continue;
      }
      if (editor.draft.dirty) {
        editor.update(undefined);
      } else {
        editor.card.remove();
        editors.delete(id);
      }
    }
  }

  function updateItems(items: Item[]) {
    let cursor = list.firstElementChild;
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      const editor =
        editors.get(item.id) ?? createItemEditor(planId, item.id, submit, state, toggle);
      editors.set(item.id, editor);
      editor.update(item, index, items.length);
      if (cursor !== editor.card) {
        const focus = document.activeElement;
        list.insertBefore(editor.card, cursor);
        if (focus instanceof HTMLElement && editor.card.contains(focus)) {
          focus.focus({ preventScroll: true });
        }
      }
      cursor = editor.card.nextElementSibling;
      seen.add(item.id);
    }
    removeMissing(seen);
  }

  return {
    get dirty() {
      return (
        titleDraft.dirty ||
        addDraft.dirty ||
        Array.from(editors.values()).some(({ draft }) => draft.dirty)
      );
    },
    root,
    tools,
    update(plan?: Plan) {
      const current = state();
      const active = current.active === planId;
      renameButton.disabled = !plan;
      addButton.disabled = !plan;
      activeHelp.hidden = !active;
      remove.hidden = !plan || active;
      emptyList.hidden = !plan || plan.items.length > 0;
      if (plan) {
        titleDraft.receive({ title: plan.title }, current.revision);
        addDraft.receive({ text: '' }, current.revision);
      }
      updateItems(plan?.items ?? []);
    },
  };
}

export function createEditor(submit: Submit, state: () => State) {
  const plans = byId<HTMLSelectElement>('plans');
  const planRoot = byId('plan-editor');
  const planTools = byId('plan-tools');
  const activate = byId<HTMLButtonElement>('activate');
  const toolbarFeedback = byId('toolbar-feedback');
  const manageFeedback = byId('manage-feedback');
  const views = new Map<string, ReturnType<typeof createPlanEditor>>();
  const page = byId('page');
  let shownRows = 0;
  let selected: string | null = null;
  const showPanel = dockPanels();
  byId('first-plan').addEventListener('click', () => {
    showPanel('manage');
    byId('create-plan').querySelector('input')?.focus();
  });
  activate.addEventListener('click', () => {
    const { active, revision } = state();
    submit(
      { planId: active === selected ? null : selected, type: 'activate' },
      revision,
      undefined,
      undefined,
      toolbarFeedback,
    );
  });

  function stats() {
    const plan = state().plans.find(({ id }) => id === selected);
    const total = plan?.items.length ?? 0;
    const visible = plan?.items.filter(({ visible: allowed }) => allowed).length ?? 0;
    const onPage =
      selected && selected === state().active ? String(shownRows) : '0 (список не в эфире)';
    byId('stats').textContent =
      `В списке: ${total} · разрешено в эфир: ${visible} · видно на странице: ${onPage}`;
  }

  const frame = createFrame(byId('preview'), ({ count, index, rows }) => {
    shownRows = rows.length;
    byId('paging').hidden = count <= 1;
    page.textContent = `Страница ${index + 1} из ${count}`;
    stats();
  });
  byId('prev').addEventListener('click', () =>
    submit({ step: -1, type: 'page' }, state().revision, undefined, undefined, toolbarFeedback),
  );
  byId('next').addEventListener('click', () =>
    submit({ step: 1, type: 'page' }, state().revision, undefined, undefined, toolbarFeedback),
  );

  const settingForm = element('form', 'flow');
  const refreshRanges = settingsFields(settingForm);
  settingForm.append(button('Сохранить оформление', undefined, true));
  const appearance = new Draft(settingForm, readSettings, refreshRanges);
  settingForm.addEventListener(
    'submit',
    draftSubmit(
      appearance,
      submit,
      () => ({
        settings: readSettings(settingForm),
        type: 'settings',
      }),
      byId('settings-feedback'),
    ),
  );
  byId('settings').append(settingForm);

  const create = byId<HTMLFormElement>('create-plan');
  const createDraft = new Draft(create, (form) => ({
    title: String(new FormData(form).get('title')).trim(),
  }));
  create.addEventListener('submit', (event) => {
    const planId = newId();
    draftSubmit(
      createDraft,
      (edit, base, confirmed, failed, feedback) =>
        submit(
          edit,
          base,
          () => {
            confirmed?.();
            selected = planId;
            showPanel(null);
            describePlans();
            planRoot
              .querySelector<HTMLInputElement>('div:not([hidden]) > .quick-add input')
              ?.focus();
          },
          failed,
          feedback,
        ),
      () => {
        const { title } = createDraft.read(create);
        return title ? { planId, title, type: 'createPlan' } : null;
      },
      manageFeedback,
    )(event);
  });

  function syncViews(current: State) {
    const available = new Map(current.plans.map((plan) => [plan.id, plan]));
    for (const [id, view] of views) {
      if (!(available.has(id) || view.dirty)) {
        view.root.remove();
        view.tools.remove();
        views.delete(id);
      }
    }
    if (!(selected && (available.has(selected) || views.has(selected)))) {
      selected = current.active ?? current.plans[0]?.id ?? null;
    }
    if (selected && !views.has(selected)) {
      const view = createPlanEditor(selected, submit, state, manageFeedback);
      views.set(selected, view);
      planRoot.append(view.root);
      planTools.append(view.tools);
    }
    for (const [id, view] of views) {
      view.root.hidden = id !== selected;
      view.tools.hidden = id !== selected;
      view.update(available.get(id));
    }
    return available;
  }

  function updateChoices(current: State, available: Map<string, Plan>) {
    const choices = current.plans.map(({ id, title }) => [id, title] as const);
    for (const id of views.keys()) {
      if (!available.has(id)) {
        choices.push([id, 'Удалённый список · черновик']);
      }
    }
    if (choices.length === 0) {
      choices.push(['', 'Списков пока нет']);
    }
    if (
      plans.options.length !== choices.length ||
      choices.some(
        ([id, title], index) =>
          plans.options[index]?.value !== id || plans.options[index]?.text !== title,
      )
    ) {
      plans.replaceChildren(...choices.map(([id, title]) => new Option(title, id)));
    }
    plans.value = selected ?? '';
  }

  function describePlans() {
    const current = state();
    const available = syncViews(current);
    updateChoices(current, available);
    byId('no-plans').hidden = selected !== null;
    activate.disabled = selected === null || !available.has(selected);
    activate.textContent = selected && selected === current.active ? 'Снять' : 'В эфир';
    activate.setAttribute(
      'aria-label',
      selected && selected === current.active ? 'Снять с эфира' : 'Активировать в эфире',
    );
    const live = byId('active');
    live.textContent = current.active
      ? `В эфире: ${available.get(current.active)?.title}`
      : 'Эфир: без плана';
    live.title = live.textContent;
    stats();
  }

  plans.addEventListener('change', () => {
    selected = plans.value;
    describePlans();
  });

  return {
    freeze: frame.freeze,
    show(clock: () => number) {
      const current = state();
      byId('editor').hidden = false;
      describePlans();
      appearance.receive(current.settings, current.revision);
      createDraft.receive({ title: '' }, current.revision);
      frame.show(project(current), clock);
    },
  };
}
