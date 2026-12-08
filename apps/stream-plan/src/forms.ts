import { type Item, MAX_VALUE, type Settings } from './model';

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function button(label: string, run?: () => void, primary = false) {
  const node = element(
    'button',
    `app-button app-button--press${primary ? ' app-button--primary' : ''}`,
    label,
  );
  node.type = run ? 'button' : 'submit';
  if (run) {
    node.addEventListener('click', () => {
      if (node.getAttribute('aria-disabled') !== 'true') {
        run();
      }
    });
  }
  return node;
}

export function field(label: string, control: HTMLElement) {
  const wrapper = element('label', 'field-input', label);
  control.classList.add('field-input__control');
  wrapper.append(control);
  return wrapper;
}

export function textInput(name: string, max: number, multi = false) {
  const control = multi ? element('textarea') : element('input');
  control.name = name;
  control.maxLength = max;
  control.required = true;
  if (control instanceof HTMLTextAreaElement) {
    control.rows = 2;
  }
  return control;
}

function numeric(name: string, min: number, max: number, required = false) {
  const input = element('input');
  input.name = name;
  input.type = 'number';
  input.step = '1';
  input.min = String(min);
  input.max = String(max);
  input.inputMode = min < 0 ? 'text' : 'numeric';
  input.required = required;
  return input;
}

function flag(name: string, label: string) {
  const wrapper = element('label', 'flag');
  const control = element('input');
  control.type = 'checkbox';
  control.name = name;
  wrapper.append(control, label);
  return wrapper;
}

function range(name: string, label: string, min = 0, max = 100, step = 10) {
  const input = element('input');
  const output = element('output');
  input.name = name;
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  const update = () => {
    output.value = `${input.value}%`;
  };
  input.addEventListener('input', update);
  const wrapper = element('label', 'field-input');
  wrapper.append(label, input, output);
  return { update, wrapper };
}

export function itemFields(form: HTMLFormElement) {
  const numbers = element('div', 'pair-fields');
  numbers.append(
    field('Число (необязательно)', numeric('value', -MAX_VALUE, MAX_VALUE)),
    field('Цель (необязательно)', numeric('goal', 1, MAX_VALUE)),
  );
  form.append(
    field('Текст пункта', textInput('text', 500, true)),
    numbers,
    flag('visible', 'Разрешить в эфире'),
    flag('checkable', 'Отмечать выполнение'),
    flag('done', 'Выполнено вручную'),
  );
}

export function settingsFields(form: HTMLFormElement) {
  const background = range('background', 'Непрозрачность подложки');
  const opacity = range('opacity', 'Непрозрачность всего виджета');
  const completed = element('select');
  completed.name = 'completed';
  completed.add(new Option('Зачеркнуть', 'strike'));
  completed.add(new Option('Оставить обычным текстом', 'plain'));
  completed.add(new Option('Скрыть выполненные', 'hide'));
  const paging = element('div', 'pair-fields');
  paging.append(
    field('Строк на странице', numeric('pageSize', 1, 50, true)),
    field('Интервал, секунд', numeric('interval', 2, 3600, true)),
  );
  form.append(
    background.wrapper,
    opacity.wrapper,
    flag('showTitle', 'Показать заголовок'),
    flag('showSummary', 'Показать сводку'),
    field('Выполненные пункты', completed),
    flag('auto', 'Листать автоматически'),
    paging,
  );
  return () => {
    background.update();
    opacity.update();
  };
}

export function readItem(form: HTMLFormElement): Omit<Item, 'id'> {
  const data = new FormData(form);
  const number = (name: string) => {
    const raw = data.get(name);
    return raw === '' ? null : Number(raw);
  };
  return {
    checkable: data.has('checkable'),
    done: data.has('done'),
    goal: number('goal'),
    text: String(data.get('text')).trim(),
    value: number('value'),
    visible: data.has('visible'),
  };
}

export function readSettings(form: HTMLFormElement): Settings {
  const data = new FormData(form);
  return {
    auto: data.has('auto'),
    background: Number(data.get('background')),
    completed: data.get('completed') as Settings['completed'],
    interval: Number(data.get('interval')),
    opacity: Number(data.get('opacity')),
    pageSize: Number(data.get('pageSize')),
    showSummary: data.has('showSummary'),
    showTitle: data.has('showTitle'),
  };
}

function fieldsDiff<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => before[key as keyof T] !== value),
  ) as Partial<T>;
}

// Track the revision at first edit, not the one received while typing.
export class Draft<T extends object> {
  private saved: T | null = null;
  private baseline: T | null = null;
  private revision = 0;
  private latest = 0;
  private editing: boolean;
  busy: boolean;
  readonly form: HTMLFormElement;
  readonly read: (form: HTMLFormElement) => T;
  private readonly painted: () => void;
  private readonly hint = element('p', 'hint');
  private readonly rebase = button('Сверить и перенести черновик', () => this.move());

  constructor(
    form: HTMLFormElement,
    read: (form: HTMLFormElement) => T,
    painted: () => void = () => undefined,
  ) {
    this.form = form;
    this.read = read;
    this.painted = painted;
    this.editing = false;
    this.busy = false;
    form.addEventListener('input', () => {
      this.editing = true;
      this.updateHint();
    });
    this.rebase.hidden = true;
    this.hint.hidden = true;
    form.append(this.hint, this.rebase);
  }

  get dirty(): boolean {
    return this.editing;
  }

  get baseRevision() {
    return this.revision;
  }

  get changes() {
    return this.baseline ? fieldsDiff(this.baseline, this.read(this.form)) : this.read(this.form);
  }

  receive(values: T, revision: number) {
    this.saved = values;
    this.latest = revision;
    if (!(this.editing || this.busy)) {
      this.reset();
    }
    this.updateHint();
  }

  confirmed(submitted: T) {
    this.busy = false;
    if (Object.keys(fieldsDiff(submitted, this.read(this.form))).length === 0) {
      this.reset();
    } else {
      this.baseline = submitted;
    }
    this.updateHint();
  }

  reset() {
    this.editing = false;
    this.revision = this.latest;
    this.baseline = this.saved;
    this.write(this.saved);
    this.updateHint();
  }

  private move() {
    const { changes } = this;
    this.revision = this.latest;
    this.baseline = this.saved;
    this.write(this.saved);
    this.write(changes);
    this.updateHint();
  }

  private write(values: Partial<T> | null) {
    if (!values) {
      return;
    }
    for (const [name, value] of Object.entries(values)) {
      const control = this.form.elements.namedItem(name);
      if (control instanceof HTMLInputElement && control.type === 'checkbox') {
        control.checked = Boolean(value);
      } else if (
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement ||
        control instanceof HTMLSelectElement
      ) {
        const next = String(value ?? '');
        if (control.value !== next) {
          control.value = next;
        }
      }
    }
    this.painted();
  }

  private updateHint() {
    const stale = this.editing && this.revision !== this.latest;
    this.hint.hidden = !this.editing;
    this.rebase.hidden = !stale;
    if (!stale) {
      this.hint.textContent = 'Есть несохранённый ввод.';
      return;
    }
    const current = Object.entries(this.changes).map(([key]) => {
      const control = this.form.elements.namedItem(key);
      const label =
        control instanceof HTMLElement
          ? control.closest('label')?.firstChild?.textContent ||
            control.closest('label')?.textContent
          : null;
      const value = this.saved?.[key as keyof T];
      const display =
        typeof value === 'boolean' ? ['нет', 'да'][Number(value)] : String(value ?? '—');
      return `${label ?? key}: ${display}`;
    });
    this.hint.textContent = `План обновился. Сохранённые значения${current.length ? `: ${current.join(' · ')}` : ' изменились'}.`;
  }
}
