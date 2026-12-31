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

/**
 * `config` muda o que a revisão 1 guarda; `motivos` entra na prévia, como a API explica o efeito.
 * Com `maquinaFora`, a revisão nova é criada mas não chega ao servidor, até alguém aplicar de novo.
 * `demora` segura a resposta de publicar e voltar, como a API esperando o servidor reiniciar.
 */
export async function revisoesFalsas(
  page: Page,
  opcoes: {
    config?: Partial<Config>;
    motivos?: string[];
    maquinaFora?: boolean;
    demora?: number;
    /** Os backups prontos de cada revisão, que voltar manda junto. */
    backupsDaRevisao?: (n: number) => object[];
  } = {},
) {
  let maquinaFora = !!opcoes.maquinaFora;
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
  let aplicada = 1;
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
    if (maquinaFora) return null;
    aplicada = rev.number;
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
    const responder = async (publicada: object | null) => {
      await new Promise((pronto) => setTimeout(pronto, opcoes.demora ?? 0));
      return route.fulfill(
        publicada
          ? { status: 201, json: publicada }
          : erro(
              502,
              "revisao_nao_aplicada",
              "A revisão foi criada, mas a máquina não respondeu. Tente aplicar de novo.",
            ),
      );
    };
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
      return responder(nova(config, { note: corpo.note }));
    }
    if (rota === "/revisions" && metodo === "GET") {
      const revisions = [...revs].reverse().map(resumo);
      return route.fulfill({ json: { currentRevision: base.number, appliedRevision: aplicada, revisions } });
    }
    if (rota === "/revisions/apply") {
      maquinaFora = false;
      aplicada = base.number;
      return route.fulfill({ json: { revision: resumo(base), applied: "restarted" } });
    }
    const [, numero, acao] = /^\/revisions\/(\d+)(?:\/(\w+))?$/.exec(rota) ?? [];
    const alvo = revs.find((rev) => rev.number === Number(numero));
    if (!alvo) return route.fulfill(erro(404, "nao_encontrado", "Revisão não encontrada."));
    if (!acao) return route.fulfill({ json: { ...resumo(alvo), config: publica(alvo.config) } });
    // Como na API, a prévia de voltar muda com a revisão atual, com a que está no servidor e a cada
    // gravação do rascunho, e traz a revisão atual (baseRevision).
    const versao = `voltar-${alvo.number}-${base.number}-${aplicada}-${edicao}`;
    if (acao === "diff")
      return route.fulfill({
        json: { ...comparar(base.config, alvo.config), baseRevision: base.number, version: versao },
      });
    if (corpo.baseRevision !== base.number)
      return route.fulfill(
        erro(409, "revisao_desatualizada", "Outra revisão foi publicada. Revise de novo."),
      );
    if (corpo.version !== versao)
      return route.fulfill(erro(409, "previa_desatualizada", "Algo mudou depois da prévia. Veja de novo."));
    // Como na API, voltar traz os backups prontos da revisão de destino (vazio se não há nenhum).
    const voltou = nova({ ...alvo.config }, { restoredFrom: alvo.number });
    return responder(voltou && { ...voltou, backups: opcoes.backupsDaRevisao?.(alvo.number) ?? [] });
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
    /** Outra pessoa publica uma revisão nova (em outra aba) enquanto a tela está aberta. */
    publicarPorFora(mudanca: Partial<Config>) {
      nova({ ...atual().config, ...mudanca }, { note: "Outra aba" });
    },
    /** Outra pessoa aplica de novo a revisão mais nova, que não tinha chegado ao servidor. */
    aplicarPorFora() {
      maquinaFora = false;
      aplicada = atual().number;
      edicao++;
    },
  };
}

/** server.properties na pasta inicial, com o `managed` que a API manda para ele. */
export function arquivoGerenciado(page: Page) {
  return page.route(new RegExp(`/api/v1/servers/${id}/files\\?path=%2F$`), (route) =>
    route.fulfill({
      json: {
        path: "/",
        entries: [
          { name: "server.properties", path: "server.properties", type: "file", size: 60, editable: true },
        ],
        managed: [
          {
            path: "/server.properties",
            editIn: "settings",
            message: "Edite pelas Configurações do servidor.",
          },
        ],
      },
    }),
  );
}
