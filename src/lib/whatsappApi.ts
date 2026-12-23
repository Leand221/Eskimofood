export class ApiClientError extends Error {
  readonly kind: 'static' | 'transient' | 'http';
  readonly status?: number;

  constructor(message: string, kind: 'static' | 'transient' | 'http', status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 15000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function parseApiJson<T>(resp: Response): Promise<T & { error?: string }> {
  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (resp.status === 200 || resp.status === 404 || resp.status === 405) {
      throw new ApiClientError(
        'O servidor Node.js (/api) não está ativo nesta hospedagem. Na Hostinger, confirme o Arquivo de entrada como server.js e o Comando de construção como npm run build.',
        'static',
        resp.status
      );
    }
    throw new ApiClientError(
      `O servidor respondeu HTTP ${resp.status} (reiniciando ou em cold-start). Reconectando...`,
      'transient',
      resp.status
    );
  }

  try {
    return (await resp.json()) as T & { error?: string };
  } catch {
    throw new ApiClientError(
      `Resposta JSON inválida do servidor (HTTP ${resp.status}).`,
      'transient',
      resp.status
    );
  }
}

export function isConnectivityFailure(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return err.kind === 'static' || err.kind === 'transient';
  }
  if (err instanceof Error) {
    return err.name === 'AbortError' || err instanceof TypeError;
  }
  return false;
}

export function formatApiFailure(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    return err.message;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return 'Tempo limite excedido ao aguardar o servidor Node.js (/api/whatsapp). Tentando reconectar...';
  }
  if (err instanceof TypeError) {
    return 'Falha de rede ao acessar /api/whatsapp. Verifique sua conexão ou aguarde o servidor responder.';
  }
  return err instanceof Error && err.message ? err.message : fallback;
}
