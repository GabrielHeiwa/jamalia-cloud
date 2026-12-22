import { lookup } from "node:dns/promises";
import { isIPv4 } from "node:net";

/** IPv4 de rede local (RFC 1918): 10.0.0.0/8, 172.16.0.0/12 e 192.168.0.0/16. */
export function isPrivateIpv4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Nome com pelo menos um ponto: nome sem ponto pode ser um container do próprio painel.
const DOTTED_NAME =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const lookupAll: Lookup = (host) => lookup(host, { all: true });

/**
 * O Wings de outra máquina só pode estar na rede local: um IPv4 privado ou um nome com ponto
 * cujos endereços sejam todos IPv4 privados. Fica de fora loopback, link-local (como o endereço
 * de metadados da nuvem), IP público, IPv6 e nome sem ponto.
 */
export async function isLanHost(host: string, resolve: Lookup = lookupAll): Promise<boolean> {
  if (isIPv4(host)) return isPrivateIpv4(host);
  if (!DOTTED_NAME.test(host) || /^[0-9.]+$/.test(host)) return false;
  try {
    const addresses = await resolve(host);
    return addresses.length > 0 && addresses.every((a) => a.family === 4 && isPrivateIpv4(a.address));
  } catch {
    return false;
  }
}
