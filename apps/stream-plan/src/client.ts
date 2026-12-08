export class RequestError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export async function send<T>(path: string, data: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'X-Stream-Plan': '1' },
      method: 'POST',
      signal: AbortSignal.timeout(12_000),
    });
  } catch (cause) {
    // biome-ignore lint/style/useErrorCause: RequestError forwards its third argument to Error.
    throw new RequestError(
      'timeout',
      'Шлюз не подтвердил запись. Проверьте подключение и текущее состояние.',
      { cause },
    );
  }
  const result = await response.json();
  if (!response.ok) {
    throw new RequestError(result.code ?? 'invalid', result.message);
  }
  return result;
}

export interface Feed<T> {
  data: T | null;
  error?: string | null;
  now: number;
  online: boolean;
}

export function follow<T>(
  path: string,
  receive: (frame: Feed<T>, clock: () => number) => void,
  lost: () => void,
) {
  const source = new EventSource(path);
  let deadline: ReturnType<typeof setTimeout>;
  const disconnected = () => {
    clearTimeout(deadline);
    lost();
  };
  source.onmessage = (event) => {
    const frame = JSON.parse(event.data) as Feed<T>;
    const received = performance.now();
    clearTimeout(deadline);
    deadline = setTimeout(disconnected, 25_000);
    receive(frame, () => frame.now + performance.now() - received);
  };
  source.onerror = disconnected;
  return () => {
    clearTimeout(deadline);
    source.close();
  };
}
