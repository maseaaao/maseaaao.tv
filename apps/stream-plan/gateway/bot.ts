import { StreamerbotClient } from '@streamerbot/client';
import {
  ACTION_ID,
  API_VERSION,
  CODE_EVENT,
  newId,
  type Operation,
  record,
  type State,
} from '../src/model';

export class ActionError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

interface Pending {
  accept: (reply: Record<string, unknown>) => void;
  command: string;
  reject: (error: ActionError) => void;
}

export class Bot {
  private readonly client: StreamerbotClient;
  private readonly pending = new Map<string, Pending>();
  private readonly connection: {
    connecting: boolean;
    dirty: boolean;
    subscribed: boolean;
    syncing: boolean;
  } = {
    connecting: false,
    dirty: false,
    subscribed: false,
    syncing: false,
  };
  private generation = 0;
  private targetRevision = 0;
  private state: State | null = null;
  private status: { online: boolean; error: string | null } = { error: null, online: false };
  private readonly changed: () => void;

  constructor(port: number, password: string | undefined, changed: () => void) {
    this.changed = changed;
    this.client = new StreamerbotClient({
      autoReconnect: true,
      host: '127.0.0.1',
      immediate: false,
      logLevel: 'none',
      onConnect: () => this.subscribe().catch(this.unexpected),
      onData: (event: unknown) => this.receive(event),
      onDisconnect: () => this.disconnected(),
      onError: () =>
        this.setStatus(false, 'Ошибка WebSocket Streamer.bot. Проверьте порт и пароль.'),
      password,
      port,
      retries: -1,
    });
    setInterval(() => {
      if (this.connection.subscribed) {
        this.refresh().catch(this.unexpected);
      } else if (this.client.ready) {
        this.subscribe().catch(this.unexpected);
      } else {
        this.connect().catch(this.unexpected);
      }
    }, 15_000);
  }

  get current() {
    return { ...this.status, state: this.state };
  }

  async start() {
    await this.connect();
  }

  private readonly unexpected = () =>
    this.setStatus(false, 'Не удалось обработать ответ Streamer.bot.');

  private async connect() {
    if (this.connection.connecting) {
      return;
    }
    this.connection.connecting = true;
    try {
      await this.client.connect();
    } catch {
      this.setStatus(false, 'Нет соединения с WebSocket Streamer.bot. Проверьте порт и пароль.');
    } finally {
      this.connection.connecting = false;
    }
  }

  private async subscribe() {
    const { generation } = this;
    try {
      const reply = await this.client.subscribe({ Custom: ['CodeEvent'] });
      if (generation !== this.generation) {
        return;
      }
      if (reply.status !== 'ok') {
        throw new Error('subscribe');
      }
      this.connection.subscribed = true;
      await this.refresh();
    } catch {
      if (generation === this.generation) {
        this.setStatus(false, 'Не удалось подписаться на Custom.CodeEvent Streamer.bot.');
      }
    }
  }

  private disconnected() {
    this.generation += 1;
    this.connection.subscribed = false;
    for (const waiter of this.pending.values()) {
      waiter.reject(
        new ActionError('offline', 'Соединение с ботом прервалось. Подтверждение не получено.'),
      );
    }
    this.setStatus(false, 'Streamer.bot недоступен. Показывается последний подтверждённый кадр.');
  }

  private receive(event: unknown) {
    if (
      !(record(event) && record(event.event)) ||
      event.event.source !== 'Custom' ||
      event.event.type !== 'CodeEvent' ||
      !record(event.data) ||
      event.data.eventName !== CODE_EVENT
    ) {
      return;
    }
    const reply = event.data.args;
    if (!record(reply) || reply.apiVersion !== API_VERSION) {
      return;
    }
    if (typeof reply.requestId === 'string') {
      const waiter = this.pending.get(reply.requestId);
      if (waiter && waiter.command === reply.command) {
        waiter.accept(reply);
      }
      return;
    }
    if (typeof reply.revision === 'number' && reply.revision > this.targetRevision) {
      this.targetRevision = reply.revision;
      this.refresh().catch(this.unexpected);
    }
  }

  private setStatus(online: boolean, error: string | null) {
    if (this.status.online === online && this.status.error === error) {
      return;
    }
    this.status = { error, online };
    this.changed();
  }

  private apply(state: State) {
    const newer = this.state === null || state.revision > this.state.revision;
    const statusChanged = !this.status.online || this.status.error !== null;
    if (newer) {
      this.state = state;
    }
    this.targetRevision = Math.max(this.targetRevision, state.revision);
    this.status = { error: null, online: true };
    if (newer || statusChanged) {
      this.changed();
    }
  }

  private async refresh(retryStale = true) {
    if (!this.connection.subscribed) {
      return;
    }
    if (this.connection.syncing) {
      this.connection.dirty = true;
      return;
    }
    this.connection.syncing = true;
    this.connection.dirty = false;
    const { generation } = this;
    let stale = false;
    try {
      const state = await this.call('getState');
      if (generation !== this.generation) {
        return;
      }
      if (state.revision < this.targetRevision) {
        stale = true;
        if (!(retryStale || this.status.online || this.connection.dirty)) {
          this.setStatus(
            false,
            'Ревизия Streamer.bot ниже уже полученной. Проверьте сохранённые данные.',
          );
        }
        return;
      }
      this.apply(state);
    } catch (error) {
      if (generation === this.generation && error instanceof ActionError) {
        this.setStatus(false, error.message);
      } else if (generation === this.generation) {
        throw error;
      }
    } finally {
      this.connection.syncing = false;
      if (this.connection.subscribed && (this.connection.dirty || generation !== this.generation)) {
        this.refresh().catch(this.unexpected);
      } else if (this.connection.subscribed && stale && retryStale) {
        this.refresh(false).catch(this.unexpected);
      }
    }
  }

  async mutate(operation: Operation) {
    if (!this.status.online) {
      throw new ActionError('offline', 'Дождитесь подтверждённого снимка Streamer.bot.');
    }
    const { generation } = this;
    try {
      const state = await this.call('mutate', operation);
      if (generation === this.generation && state.revision >= this.targetRevision) {
        this.apply(state);
      }
      return state.revision;
    } catch (error) {
      this.refresh().catch(this.unexpected);
      throw error;
    }
  }

  private async call(command: string, operation?: Operation): Promise<State> {
    if (!(this.connection.subscribed && this.client.ready)) {
      throw new ActionError('offline', 'Streamer.bot недоступен.');
    }
    const requestId = newId();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
        let accepted = false;
        let result: Record<string, unknown> | null = null;
        const finish = () => {
          if (accepted && result) {
            resolve(result);
          }
        };
        this.pending.set(requestId, {
          accept: (value) => {
            result ??= value;
            finish();
          },
          command,
          reject,
        });
        timer = setTimeout(() => {
          reject(
            new ActionError(
              'timeout',
              'Action не подтвердил запись. Проверьте импорт и текущее состояние.',
            ),
          );
        }, 7000);
        this.client
          .doAction(
            { id: ACTION_ID },
            { command, payloadJson: JSON.stringify(operation ?? {}), requestId },
          )
          .then(
            (ack) => {
              if (ack.status !== 'ok') {
                reject(
                  new ActionError(
                    'offline',
                    'Streamer.bot отклонил вызов. Проверьте, что STREAM PLAN | API импортирован и включён.',
                  ),
                );
                return;
              }
              accepted = true;
              finish();
            },
            () => {
              reject(new ActionError('offline', 'Вызов STREAM PLAN | API не принят.'));
            },
          );
      });
      if (reply.ok !== true) {
        throw new ActionError(
          typeof reply.code === 'string' ? reply.code : 'storage',
          typeof reply.message === 'string' ? reply.message : 'Action вернул ошибку.',
        );
      }
      if (
        !record(reply.state) ||
        reply.state.schema !== 1 ||
        !Number.isSafeInteger(reply.state.revision)
      ) {
        throw new ActionError('schema', 'Неподдерживаемый снимок STREAM PLAN | API.');
      }
      return reply.state as unknown as State;
    } finally {
      clearTimeout(timer);
      this.pending.delete(requestId);
    }
  }
}
