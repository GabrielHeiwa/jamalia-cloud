import { request } from "@/lib/api/http";
export type Player = { name: string; uuid: string };
type Lista = { enabled: boolean; players: Player[] };

export function lista(id: string) {
  const path = `/servers/${encodeURIComponent(id)}/allowlist`;
  return {
    ver: () => request<Lista>(path),
    adicionar: (name: string) => request<Player>(`${path}/players`, { method: "POST", body: { name } }),
    remover: (uuid: string) =>
      request<void>(`${path}/players/${encodeURIComponent(uuid)}`, { method: "DELETE" }),
  };
}
