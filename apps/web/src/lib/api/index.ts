import { acesso } from "./acesso";
import { real } from "./real";
import { simulado } from "./simulado";

/** Enquanto a API não liga servidores, as telas de servidor usam a versão simulada. Máquinas são reais. */
export const SIMULADO = process.env.NEXT_PUBLIC_JAMALIA_SIMULADO !== "false";

export const api = { ...acesso, ...(SIMULADO ? simulado : real) };

export { ApiError } from "./http";
export { baixarConfig, maquinas } from "./maquinas";
export type * from "./tipos";
