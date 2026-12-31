import { acesso } from "./acesso";
import { real } from "./real";

/** Login, máquinas e servidores: tudo vem da API real. */
export const api = { ...acesso, ...real };

export { ApiError, semApi } from "./http";
export { baixarConfig, maquinas } from "./maquinas";
export type * from "./tipos";
