import { ApiError } from "@/lib/api";

export type Item = {
  name: string;
  path: string;
  type: "file" | "directory";
  editable?: boolean;
  size?: number;
};
export const mib = 1024 * 1024;
export const limiteEditor = "O editor aceita texto de até 2 MiB. Use Baixar para arquivos maiores.";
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

/** Arquivo que o painel controla e só muda por outra tela (o server.properties, pelas Configurações). */
export type Gerenciado = { path: string; editIn: string; message: string };
const semBarra = (path: string) => path.replace(/^\/+/, "");

export async function listar(id: string, path: string): Promise<{ entries: Item[]; managed: Gerenciado[] }> {
  const { entries, managed = [] } = await (await pedido(id, "", path)).json();
  return { entries, managed: managed.map((m: Gerenciado) => ({ ...m, path: semBarra(m.path) })) };
}
export const gerenciado = (lista: Gerenciado[], item: Item) =>
  lista.find((m) => m.path === semBarra(item.path));

export async function baixar(id: string, path: string) {
  return (await pedido(id, "/download", path)).blob();
}

export async function ler(id: string, path: string) {
  return (await pedido(id, "/content", path)).text();
}

export async function salvar(id: string, path: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  if (blob.size > 2 * mib) throw new Error(limiteEditor);
  await pedido(id, "/content", path, { method: "PUT", body: blob });
}

export async function enviar(id: string, path: string, files: File[]) {
  if (files.reduce((n, file) => n + file.size, 0) > 100 * mib) throw new Error("Envie até 100 MiB por vez.");
  const body = new FormData();
  for (const file of files) {
    if (/[/\\]|^\.{1,2}$/.test(file.name)) throw new Error("Nome de arquivo inválido.");
    body.append("files", file);
  }
  await pedido(id, "/upload", path, { method: "POST", body });
}
