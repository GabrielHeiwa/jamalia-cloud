import { Socket } from "node:net";

/**
 * Confere por TCP se algum programa já ouve na porta: true se a conexão abre, false se a máquina
 * recusa. Sem resposta (firewall, rede) devolve null: não dá para saber, e a criação segue.
 */
export function portInUse(host: string, port: number, timeoutMs = 1500): Promise<boolean | null> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (result: boolean | null) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done(null));
    socket.once("connect", () => done(true));
    socket.once("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ECONNREFUSED" ? false : null),
    );
    socket.connect(port, host);
  });
}
