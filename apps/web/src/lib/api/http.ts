/** Erro no formato da API: `code` é estável para a tela decidir, `message` já vem em português. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** O corpo inteiro, quando traz mais que o erro (ex.: a prévia nova de um 409). */
    readonly body?: unknown,
  ) {
    super(message);
  }
}

/** A leitura nem chegou à API (sem conexão) ou a API não respondeu: vale tentar de novo sozinho. */
export const semApi = (err?: ApiError) => err?.code === "sem_conexao" || err?.code === "sem_resposta";

const OFFLINE = "Não foi possível falar com o painel. Confira se a API está ligada e tente de novo.";

/**
 * Uma leitura (GET) sem resposta em 15 s vira erro, e a tela mostra o aviso com "Tentar de novo" em vez de
 * ficar só carregando. A API desiste da máquina em 3 a 10 s, então 15 s sem nada é a própria API parada.
 * As ações (publicar, voltar, ligar) não têm limite: aplicar uma revisão pode levar minutos.
 */
const LIMITE_LEITURA_MS = 15_000;
const SEM_RESPOSTA = "A API não respondeu em 15 segundos. Confira se ela está ligada e tente de novo.";

export async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; text?: boolean } = {},
): Promise<T> {
  const method = init.method ?? "GET";
  const limite = method === "GET" ? AbortSignal.timeout(LIMITE_LEITURA_MS) : undefined;
  const falhou = () =>
    limite?.aborted ? new ApiError(0, "sem_resposta", SEM_RESPOSTA) : new ApiError(0, "sem_conexao", OFFLINE);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      credentials: "same-origin",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: limite,
    });
  } catch {
    throw falhou();
  }
  if (response.status === 204) return undefined as T;
  // O limite vale também para o corpo: cabeçalho que chega sem o resto continua sendo "sem resposta".
  if (init.text && response.ok) return (await response.text().catch(() => Promise.reject(falhou()))) as T;
  // 202 de ligar/desligar pode vir sem corpo (SyntaxError); cortado pela conexão (TypeError) não chegou.
  const cortado = (err: unknown) => limite?.aborted || err instanceof TypeError;
  const data = await response.json().catch((err) => (cortado(err) ? Promise.reject(falhou()) : null));
  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? "erro_desconhecido", data?.message ?? OFFLINE, data);
  }
  return data as T;
}
