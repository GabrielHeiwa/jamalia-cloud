import type { Page } from "@playwright/test";
import { id, servidor } from "./servidor";

// Backups com respostas falsas no formato de docs/api/openapi.yaml (apps/api/src/routes/backups.ts).
// A API de verdade é testada no apps/api; aqui é a tela.
type Backup = {
  id: string;
  kind: "daily" | "publish" | "before_revert" | "manual";
  weekly: boolean;
  status: "creating" | "ready" | "failed";
  failure: string | null;
  revision: number | null;
  minecraftVersion: string;
  paperBuild: number;
  sizeBytes: number | null;
  checksum: string | null;
  savePaused: boolean;
  note: string | null;
  createdAt: string;
  finishedAt: string | null;
  lastRestore: { status: string; startedAt: string; finishedAt: string | null } | null;
};
let seq = 0;
export function backup(extra: Partial<Backup> = {}): Backup {
  seq++;
  const createdAt = extra.createdAt ?? new Date(Date.UTC(2026, 11, 20, 4, seq)).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    kind: "daily",
    weekly: false,
    status: "ready",
    failure: null,
    revision: 1,
    minecraftVersion: "1.21.4",
    paperBuild: 232,
    sizeBytes: 52_428_800,
    checksum: "sha1:2fd4e1c67a2d28fced849ee1bb76e7391b93eb12",
    savePaused: true,
    note: null,
    createdAt,
    finishedAt: createdAt,
    lastRestore: null,
    ...extra,
  };
}

/** `lista` vem do mais antigo para o mais novo; a API manda do mais novo para o mais antigo. A cópia de um
 *  backup manual termina `copia` ms depois do pedido. Com `recusar`, criar responde esse erro. */
export async function backupsFalsos(
  page: Page,
  opcoes: {
    lista?: Backup[];
    copia?: number;
    /** A restauração termina `restauro` ms depois do pedido, com o servidor desligado. */
    restauro?: number;
    recusar?: { status: number; error: string; message: string };
  } = {},
) {
  const lista = [...(opcoes.lista ?? [])];
  const pedidos: unknown[] = [];
  // Restaurar e apagar: o que chegou à API ({ metodo, backup, confirm }), na ordem.
  const mudancas: { metodo: string; backup: string; confirm: string | null }[] = [];
  let restoring: string | null = null;
  let estado = servidor.state;
  const erro = (status: number, error: string, message: string) =>
    ({ status, json: { error, message } }) as const;
  await page.route(`**/api/v1/servers/${id}`, (route) =>
    route.fulfill({ json: { ...servidor, state: estado } }),
  );
  await page.route(`**/api/v1/servers/${id}/power`, (route) => {
    estado = "starting";
    return route.fulfill({ status: 202 });
  });
  await page.route(new RegExp(`/api/v1/servers/${id}/backups/[0-9a-f-]+(/restore)?(\\?.*)?$`), (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const backupId = url.pathname.split("/backups/")[1]?.split("/")[0] ?? "";
    const x = lista.find((b) => b.id === backupId);
    const restaurar = url.pathname.endsWith("/restore");
    const confirm = restaurar
      ? (((req.postDataJSON() ?? {}) as { confirm?: string }).confirm ?? null)
      : url.searchParams.get("confirm");
    mudancas.push({ metodo: restaurar ? "restore" : req.method(), backup: backupId, confirm });
    if (!x) return route.fulfill(erro(404, "nao_encontrado", "Backup não encontrado."));
    if (confirm !== servidor.name)
      return route.fulfill(erro(422, "confirmacao_invalida", "O nome não confere com o do servidor."));
    if (!restaurar) {
      lista.splice(lista.indexOf(x), 1);
      return route.fulfill({ status: 204 });
    }
    // Mesma regra da API: o backup precisa ser da versão do servidor da revisão aplicada.
    if (x.minecraftVersion !== servidor.minecraftVersion)
      return route.fulfill({
        status: 409,
        json: {
          error: "versao_diferente",
          message: `Este backup é de outra versão do servidor. Volte para a revisão ${x.revision} antes.`,
          revision: x.revision,
        },
      });
    restoring = x.id;
    estado = "offline";
    x.lastRestore = { status: "restoring", startedAt: new Date().toISOString(), finishedAt: null };
    setTimeout(() => {
      restoring = null;
      x.lastRestore = {
        ...(x.lastRestore as object),
        status: "done",
        finishedAt: new Date().toISOString(),
      } as Backup["lastRestore"];
    }, opcoes.restauro ?? 1500);
    return route.fulfill({ status: 202, json: x });
  });
  await page.route(new RegExp(`/api/v1/servers/${id}/backups$`), async (route) => {
    const req = route.request();
    if (req.method() === "GET")
      return route.fulfill({
        json: {
          backups: [...lista].reverse(),
          restoring,
          directory: "/srv/jamalia-backups",
          dailyHour: 4,
          retention: { daily: 7, weekly: 4, publish: 10, before_revert: 10 },
        },
      });
    const corpo = (req.postDataJSON() ?? {}) as { note?: string };
    pedidos.push(corpo);
    if (opcoes.recusar)
      return route.fulfill({
        status: opcoes.recusar.status,
        json: { error: opcoes.recusar.error, message: opcoes.recusar.message },
      });
    const novo = backup({
      kind: "manual",
      status: "creating",
      sizeBytes: null,
      finishedAt: null,
      note: corpo.note ?? null,
      revision: 3,
      createdAt: new Date().toISOString(),
    });
    lista.push(novo);
    setTimeout(
      () => Object.assign(novo, { status: "ready", sizeBytes: 1_288_490_189 }),
      opcoes.copia ?? 1500,
    );
    return route.fulfill({ status: 202, json: novo });
  });
  return { pedidos, mudancas };
}
