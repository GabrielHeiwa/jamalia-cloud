import type { Page } from "@playwright/test";
import { id } from "./servidor";

// Rascunho e revisões com respostas falsas no formato de docs/api/openapi.yaml (apps/api/src/routes/drafts.ts,
// revisions.ts e publish.ts). A API de verdade é testada no apps/api; aqui é a tela.
type Config = {
  minecraftVersion: string;
  paperBuild: number;
  memoryMb: number;
  cpuPercent: number | null;
  diskMb: number | null;
  properties: Record<string, string>;
  secrets: Record<string, string>;
};
const PESO = { nothing: 0, live: 1, restart: 2, reinstall: 3 } as const;
type Needs = keyof typeof PESO;
const AJUSTES = [
  ["minecraftVersion", "reinstall"],
  ["paperBuild", "reinstall"],
  ["memoryMb", "restart"],
  ["cpuPercent", "live"],
  ["diskMb", "live"],
] as const;

const versao = (v: string) => v.split(".").map(Number);
const maisAntiga = (a: string, b: string) => {
  const [x, y] = [versao(a), versao(b)];
  const i = x.findIndex((n, k) => n !== (y[k] ?? 0));
  return i >= 0 && (x[i] ?? 0) > (y[i] ?? 0);
};

function diferencas(antes: Record<string, string>, depois: Record<string, string>, kind: string) {
  return [...new Set([...Object.keys(antes), ...Object.keys(depois)])].sort().flatMap((key) => {
    const [from, to] = [antes[key], depois[key]];
    if (from === to) return [];
    const change = from === undefined ? "added" : to === undefined ? "removed" : "changed";
    return [kind === "secret" ? { kind, key, change } : { kind, key, change, from, to }];
  });
}

/** Mesma regra da API: senhas só pelo nome, e o servidor faz o mais pesado que alguma mudança pede. */
function comparar(a: Config, b: Config) {
  let needs = "nothing" as Needs;
  const pedir = (n: Needs) => {
    if (PESO[n] > PESO[needs]) needs = n;
  };
  const changes: object[] = [];
  for (const [key, pede] of AJUSTES) {
    if (a[key] === b[key]) continue;
    changes.push({ kind: "setting", key, change: "changed", from: a[key], to: b[key] });
    pedir(pede);
  }
  const resto = [
    ...diferencas(a.properties, b.properties, "property"),
    ...diferencas(a.secrets, b.secrets, "secret"),
  ];
  if (resto.length) pedir("restart");
  return {
    changes: [...changes, ...resto],
    needs,
    downgrade: maisAntiga(a.minecraftVersion, b.minecraftVersion),
    reasons: [] as string[],
  };
}

const publica = ({ secrets, ...config }: Config) => ({
  ...config,
  secretKeys: Object.keys(secrets).sort(),
  plugins: [],
});
const erro = (status: number, error: string, message: string) => ({ status, json: { error, message } });

/** `config` muda o que a revisão 1 guarda; `motivos` entra na prévia, como a API explica o efeito. */
export async function revisoesFalsas(
  page: Page,
  opcoes: { config?: Partial<Config>; motivos?: string[] } = {},
) {
  const revs = [
    {
      number: 1,
      createdAt: "2026-12-20T12:00:00.000Z",
      author: null as string | null,
      note: "Estado do servidor ao ativar as revisões" as string | null,
      restoredFrom: null as number | null,
      commit: "c1",
      config: {
        minecraftVersion: "1.21.4",
        paperBuild: 232,
        memoryMb: 4096,
        cpuPercent: null,
        diskMb: null,
        properties: { difficulty: "normal", "max-players": "20", motd: "Vale do Cedro" },
        secrets: { "rcon.password": "senha-antiga-do-rcon" },
        ...opcoes.config,
      } as Config,
    },
  ];
  let rascunho: { config: Config; updatedAt: string } | null = null;
  // Cada mudança no rascunho troca a versão, como na API: publicar precisa mandar a que viu.
  let edicao = 1;
  const atual = () => revs[revs.length - 1] as (typeof revs)[number];
  const resumo = ({ config: _, ...rev }: (typeof revs)[number]) => rev;
  function nova(config: Config, extra: { note?: string | null; restoredFrom?: number }) {
    const antes = atual();
    const rev = {
      number: antes.number + 1,
      createdAt: new Date().toISOString(),
      author: "dono",
      note: extra.note ?? null,
      restoredFrom: extra.restoredFrom ?? null,
      commit: `c${antes.number + 1}`,
      config,
    };
    const { needs } = comparar(antes.config, config);
    revs.push(rev);
    edicao++;
    return {
      revision: resumo(rev),
      applied: needs === "restart" ? "restarted" : needs === "reinstall" ? "reinstalling" : "live",
    };
  }

  await page.route("**/api/v1/catalog/minecraft-versions", (route) =>
    route.fulfill({
      json: {
        versions: [
          { version: "1.21.4", javaVersion: 21 },
          { version: "1.21.1", javaVersion: 21 },
        ],
      },
    }),
  );
  await page.route(new RegExp(`/api/v1/servers/${id}/(draft|revisions)`), async (route) => {
    const req = route.request();
    const rota = new URL(req.url()).pathname.split(`/servers/${id}`)[1] ?? "";
    const metodo = req.method();
    const corpo = metodo === "GET" || metodo === "DELETE" ? {} : (req.postDataJSON() ?? {});
    const base = atual();
    const verRascunho = () => {
      const config = rascunho?.config ?? base.config;
      const previa = comparar(base.config, config);
      return route.fulfill({
        json: {
          ...previa,
          reasons: [...previa.reasons, ...(opcoes.motivos ?? [])],
          saved: !!rascunho,
          baseRevision: base.number,
          config: publica(config),
          updatedAt: rascunho?.updatedAt ?? null,
          updatedBy: rascunho ? "dono" : null,
          version: `v${edicao}`,
        },
      });
    };
    if (rota === "/draft" && metodo === "GET") return verRascunho();
    if (rota === "/draft" && metodo === "PUT") {
      const secrets = { ...(rascunho?.config ?? base.config).secrets };
      for (const [key, value] of Object.entries(corpo.secrets ?? {})) {
        if (value === null) delete secrets[key];
        else secrets[key] = value as string;
      }
      const mesma = corpo.minecraftVersion === base.config.minecraftVersion;
      const config = { ...corpo, paperBuild: mesma ? base.config.paperBuild : 130, secrets };
      rascunho = { config, updatedAt: new Date().toISOString() };
      edicao++;
      return verRascunho();
    }
    if (rota === "/draft" && metodo === "DELETE") {
      rascunho = null;
      edicao++;
      return route.fulfill({ status: 204 });
    }
    if (rota === "/draft/publish") {
      if (!rascunho) return route.fulfill(erro(409, "sem_rascunho", "Não há rascunho para publicar."));
      if (corpo.baseRevision !== base.number)
        return route.fulfill(
          erro(409, "revisao_desatualizada", "Outra revisão foi publicada. Revise de novo."),
        );
      if (corpo.version !== `v${edicao}`)
        return route.fulfill(erro(409, "previa_desatualizada", "Algo mudou depois da prévia. Veja de novo."));
      const config = rascunho.config;
      rascunho = null;
      return route.fulfill({ status: 201, json: nova(config, { note: corpo.note }) });
    }
    return route.fulfill(erro(404, "nao_encontrado", "Rota sem resposta falsa."));
  });

  return {
    /** Outra pessoa muda o rascunho enquanto a tela está aberta. */
    editarPorFora(mudanca: Partial<Config>) {
      rascunho = {
        config: { ...(rascunho?.config ?? atual().config), ...mudanca },
        updatedAt: new Date().toISOString(),
      };
      edicao++;
    },
  };
}
