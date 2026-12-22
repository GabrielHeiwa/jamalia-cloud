import { ApiError, SIMULADO } from "@/lib/api";

export type Item = {
  name: string;
  path: string;
  type: "file" | "directory";
  editable?: boolean;
  size?: number;
};
const mib = 1024 * 1024;
const limite = "O editor aceita texto de até 2 MiB. Use Baixar para arquivos maiores.";
const pastas = ["config", "logs", "plugins"];
// Somente na memória da aba. Nenhum arquivo de teste é enviado ou gravado no disco do painel.
const exemplos = new Map<string, Map<string, Blob>>();

function dados(id: string) {
  let files = exemplos.get(id);
  if (!files) {
    files = new Map([
      ["config/paper.yml", new Blob(["# Configuração do mundo\nspawn:\n  keep-spawn-loaded: true\n"])],
      ["logs/latest.log", new Blob(["Servidor iniciado.\n"])],
      [
        "server.properties",
        new Blob([
          "motd=Bem-vindo ao servidor!\nmax-players=20\ndifficulty=normal\ngamemode=survival\nwhite-list=true\n",
        ]),
      ],
      ["bukkit.yml", new Blob(["settings:\n  allow-end: true\n"])],
    ]);
    exemplos.set(id, files);
  }
  return files;
}

async function pedido(id: string, route: string, path: string, init?: RequestInit) {
  const url = `/api/v1/servers/${encodeURIComponent(id)}/files${route}?${new URLSearchParams({ path })}`;
  const r = await fetch(url, init).catch(() => {
    throw new Error("Sem conexão. Tente de novo.");
  });
  if (!r.ok) {
    const data = await r.json().catch(() => null);
    throw new ApiError(
      r.status,
      data?.error ?? "arquivo",
      data?.message ?? "Não foi possível acessar o arquivo.",
    );
  }
  return r;
}

export async function listar(id: string, path: string): Promise<Item[]> {
  if (!SIMULADO) return (await (await pedido(id, "", path)).json()).entries;
  const prefix = path === "/" ? "" : `${path}/`;
  const items: Item[] = prefix ? [] : pastas.map((name) => ({ name, path: name, type: "directory" }));
  for (const [key, file] of dados(id)) {
    if (!key.startsWith(prefix) || key.slice(prefix.length).includes("/")) continue;
    items.push({
      name: key.slice(prefix.length),
      path: key,
      type: "file",
      size: file.size,
      editable: file.size <= 2 * mib,
    });
  }
  return items;
}

export async function baixar(id: string, path: string) {
  if (!SIMULADO) return (await pedido(id, "/download", path)).blob();
  const file = dados(id).get(path);
  if (!file) throw new Error("Arquivo não encontrado.");
  return file;
}

export async function ler(id: string, path: string) {
  if (!SIMULADO) return (await pedido(id, "/content", path)).text();
  const file = await baixar(id, path);
  if (file.size > 2 * mib) throw new Error(limite);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    if (text.includes("\0")) throw new Error();
    return text;
  } catch {
    throw new Error("Este arquivo não é texto. Use Baixar.");
  }
}

export async function salvar(id: string, path: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  if (blob.size > 2 * mib) throw new Error(limite);
  if (SIMULADO) dados(id).set(path, blob);
  else await pedido(id, "/content", path, { method: "PUT", body: blob });
}

export async function enviar(id: string, path: string, files: File[]) {
  if (files.reduce((n, file) => n + file.size, 0) > 100 * mib) throw new Error("Envie até 100 MiB por vez.");
  const body = new FormData();
  for (const file of files) {
    if (/[/\\]|^\.{1,2}$/.test(file.name)) throw new Error("Nome de arquivo inválido.");
    body.append("files", file);
  }
  if (!SIMULADO) await pedido(id, "/upload", path, { method: "POST", body });
  else for (const file of files) dados(id).set(path === "/" ? file.name : `${path}/${file.name}`, file);
}
