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

const OFFLINE = "Não foi possível falar com o painel. Confira se a API está ligada e tente de novo.";

export async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; text?: boolean } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, "sem_conexao", OFFLINE);
  }
  if (response.status === 204) return undefined as T;
  if (init.text && response.ok) return (await response.text()) as T;
  // 202 de ligar/desligar pode vir sem corpo.
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? "erro_desconhecido", data?.message ?? OFFLINE, data);
  }
  return data as T;
}
