import { SIMULADO } from "@/lib/api";
import { request } from "@/lib/api/http";
export type Player = { name: string; uuid: string };
type Lista = { enabled: boolean; players: Player[] };

export function lista(id: string) {
  const path = `/servers/${encodeURIComponent(id)}/allowlist`;
  const key = `jamalia:simulado:jogadores:${id}`;
  const local = (): Player[] => JSON.parse(localStorage.getItem(key) ?? "[]");
  const guardar = (players: Player[]) => localStorage.setItem(key, JSON.stringify(players));
  return {
    async ver(): Promise<Lista> {
      if (!SIMULADO) return request<Lista>(path);
      return { enabled: true, players: local() };
    },
    async adicionar(name: string) {
      if (!SIMULADO) return request<Player>(`${path}/players`, { method: "POST", body: { name } });
      const player = { name, uuid: crypto.randomUUID() };
      guardar([...local(), player]);
      return player;
    },
    async remover(uuid: string) {
      if (!SIMULADO)
        return request<void>(`${path}/players/${encodeURIComponent(uuid)}`, { method: "DELETE" });
      guardar(local().filter((p) => p.uuid !== uuid));
    },
  };
}
