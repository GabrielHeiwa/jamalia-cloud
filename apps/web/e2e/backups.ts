import type { Page } from "@playwright/test";
import { id } from "./servidor";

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
  lastRestore: null;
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
    recusar?: { status: number; error: string; message: string };
  } = {},
) {
  const lista = [...(opcoes.lista ?? [])];
  const pedidos: unknown[] = [];
  await page.route(new RegExp(`/api/v1/servers/${id}/backups$`), async (route) => {
    const req = route.request();
    if (req.method() === "GET")
      return route.fulfill({
        json: {
          backups: [...lista].reverse(),
          restoring: null,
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
  return { pedidos };
}
