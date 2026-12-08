import { follow, RequestError, send } from './client';
import { createDemo, editDemo, emptyState } from './demo';
import { byId, createEditor } from './editor';
import { button, element } from './forms';
import { type Edit, newId, OPERATION_WINDOW, type Operation, type State } from './model';

const demo = new URLSearchParams(location.search).get('demo') === '1';
const notice = byId('notice');
let state = demo ? createDemo() : emptyState();
let online = demo;
let clock = Date.now;
let stopFeed: (() => void) | undefined;
const confirmations = new Map<Operation, { revision: number; callback: () => void }>();

function message(text: string, box = notice) {
  box.querySelector('[data-message]')?.remove();
  const alert = element('p', '', text);
  alert.dataset.message = 'true';
  alert.setAttribute('role', 'alert');
  box.prepend(alert);
  box.hidden = false;
}

const reportError = () => message('Не удалось обработать ответ шлюза.');

function status(text: string, available: boolean) {
  online = available;
  byId('connection').textContent = text;
  byId('connection-dot').dataset.status = available ? 'connected' : 'disconnected';
  if (!online) {
    editor.freeze();
  }
}

function flush() {
  for (const [operation, entry] of confirmations) {
    if (entry.revision > state.revision) {
      continue;
    }
    confirmations.delete(operation);
    entry.callback();
  }
}

function offerRetry(
  sendAgain: () => void,
  operation: Operation,
  box: HTMLElement,
  failed?: () => void,
) {
  const row = element('div', 'flow');
  row.append(
    element(
      'p',
      '',
      'Исход операции неизвестен. Сверьте сохранённые данные; повтор использует тот же ID.',
    ),
  );
  row.append(
    button('Запросить подтверждение повторно', () => {
      if (!online) {
        message('Дождитесь восстановления связи.', box);
        return;
      }
      remove();
      if (clock() - operation.operationAt >= OPERATION_WINDOW) {
        failed?.();
        message(
          'Окно повтора истекло. Сверьте текущий снимок; прежняя команда не отправлена.',
          box,
        );
      } else {
        sendAgain();
      }
    }),
    button('Оставить черновик', () => {
      remove();
      failed?.();
    }),
  );
  function remove() {
    row.remove();
    box.hidden = box.childElementCount === 0;
  }
  box.append(row);
  box.hidden = false;
}

async function commit(
  operation: Operation,
  confirmed?: () => void,
  failed?: () => void,
  box = notice,
) {
  box.querySelector('[data-message]')?.remove();
  box.hidden = box.childElementCount === 0;
  if (!online) {
    failed?.();
    message('Нет связи с Action. Черновик остался в редакторе.', box);
    return;
  }
  try {
    const { revision } = demo
      ? { revision: editDemoState(operation.edit) }
      : await send<{ revision: number }>('/api/edit', operation);
    if (confirmed) {
      confirmations.set(operation, { callback: confirmed, revision });
    }
    flush();
  } catch (error) {
    const failure =
      error instanceof RequestError
        ? error
        : new RequestError('invalid', 'Не удалось обработать ответ.');
    message(failure.message, box);
    if (failure.code === 'timeout' || failure.code === 'offline' || failure.code === 'session') {
      offerRetry(
        () => commit(operation, confirmed, failed, box).catch(reportError),
        operation,
        box,
        failed,
      );
      if (failure.code === 'session') {
        session().catch(reportError);
      }
    } else {
      failed?.();
    }
  }
}

function editDemoState(edit: Edit) {
  state = editDemo(state, edit, clock());
  editor.show(clock);
  return state.revision;
}

const editor = createEditor(
  (edit, baseRevision, confirmed, failed, box) => {
    commit(
      { baseRevision, edit, operationAt: Math.floor(clock()), operationId: newId() },
      confirmed,
      failed,
      box,
    ).catch(reportError);
  },
  () => state,
);

async function session() {
  try {
    const response = await fetch('/api/session', { signal: AbortSignal.timeout(5000) });
    const { authenticated } = await response.json();
    if (!authenticated) {
      stopFeed?.();
      status('Нет доступа', false);
      byId('editor').hidden = true;
      message('Админка доступна только с этого ПК и из домашней сети.');
      return;
    }
    stopFeed?.();
    notice.querySelector('[data-message]')?.remove();
    if (notice.childElementCount === 0) {
      notice.hidden = true;
    }
    stopFeed = follow<State>(
      '/api/admin',
      (frame, serverClock) => {
        clock = serverClock;
        status(
          frame.online ? 'На связи' : (frame.error ?? 'Ожидается снимок Streamer.bot…'),
          frame.online,
        );
        if (frame.online && frame.data && frame.data.revision >= state.revision) {
          state = frame.data;
          editor.show(clock);
          flush();
        }
      },
      () => {
        status('Потеряна связь со шлюзом. Черновики сохранены во вкладке.', false);
        checkSession().catch(reportError);
      },
    );
  } catch {
    status('Шлюз недоступен. Проверьте, что stream-plan.exe запущен.', false);
    retrySession();
  }
}

let sessionTimer: ReturnType<typeof setTimeout> | undefined;
function retrySession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => session().catch(reportError), 3000);
}

async function checkSession() {
  try {
    const response = await fetch('/api/session', { signal: AbortSignal.timeout(3000) });
    if (!(await response.json()).authenticated) {
      await session();
    }
  } catch {
    retrySession();
  }
}

if (demo) {
  status('Демо · данные только во вкладке', true);
  editor.show(clock);
} else {
  session().catch(reportError);
}
