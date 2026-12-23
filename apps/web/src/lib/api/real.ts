import { request } from "./http";
import type { Machine, MinecraftVersion, ResourcesApi, Server } from "./tipos";

/** Rotas de máquinas e servidores como estão no contrato (docs/api/openapi.yaml). */
export const real: ResourcesApi = {
  async listMachines() {
    return (await request<{ machines: Machine[] }>("/machines")).machines;
  },
  async listVersions() {
    return (await request<{ versions: MinecraftVersion[] }>("/catalog/minecraft-versions")).versions;
  },
  async listServers() {
    return (await request<{ servers: Server[] }>("/servers")).servers;
  },
  getServer: (id) => request<Server>(`/servers/${encodeURIComponent(id)}`),
  createServer: (body) => request<Server>("/servers", { method: "POST", body }),
  async suggestPort(machineId) {
    return (await request<{ port: number }>(`/machines/${encodeURIComponent(machineId)}/free-port`)).port;
  },
  async power(id, action) {
    await request<void>(`/servers/${encodeURIComponent(id)}/power`, { method: "POST", body: { action } });
  },
  acceptEula: (id) =>
    request<Server>(`/servers/${encodeURIComponent(id)}/eula`, { method: "POST", body: { accepted: true } }),
  async deleteServer(id, confirm) {
    const query = new URLSearchParams({ confirm });
    await request<void>(`/servers/${encodeURIComponent(id)}?${query}`, { method: "DELETE" });
  },
};
