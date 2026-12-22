import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Cifra segredos com AES-256-GCM. O texto guardado é "v1.<iv>.<tag>.<cifrado>" em base64url.
// O `context` (por exemplo, o id do token) entra como dado autenticado: um segredo copiado
// para outra linha do banco não decifra.

export function encryptSecret(key: Buffer, plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url"))].join(".");
}

export function decryptSecret(key: Buffer, box: string, context: string): string {
  const [version, iv, tag, data] = box.split(".");
  if (version !== "v1" || !iv || !tag || data === undefined)
    throw new Error("segredo em formato desconhecido");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
