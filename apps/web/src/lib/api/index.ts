import { acesso } from "./acesso";
import { real } from "./real";
import { simulado } from "./simulado";

/** Enquanto a API não tem máquinas e servidores, as telas usam a versão simulada. */
export const SIMULADO = process.env.NEXT_PUBLIC_JAMALIA_SIMULADO !== "false";

export const api = { ...acesso, ...(SIMULADO ? simulado : real) };

export { ApiError } from "./http";
export type * from "./tipos";
