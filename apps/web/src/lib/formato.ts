const numero = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const relativo = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });

/** 4096 → "4 GB"; 512 → "512 MB"; 0 → "0 GB". */
export function memoria(mb: number): string {
  if (mb === 0) return "0 GB";
  return mb >= 1024 ? `${numero.format(mb / 1024)} GB` : `${numero.format(mb)} MB`;
}

/** Tamanho de arquivo: 1023 → "1.023 B"; 1536 → "1,5 KB"; 1288490189 → "1,2 GB". */
export function tamanho(bytes: number): string {
  const unidades = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < unidades.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${numero.format(bytes)} ${unidades[i]}`;
}

const inteiro = new Intl.NumberFormat("pt-BR");
/** Valor exato, sempre em MiB: 1024 → "1.024 MiB (1 GB)"; 1025 → "1.025 MiB". GB só quando é inteiro. */
export const mibExato = (mb: number) =>
  `${inteiro.format(mb)} MiB${mb > 0 && mb % 1024 === 0 ? ` (${mb / 1024} GB)` : ""}`;

/** Data ISO → "há instantes", "há 5 minutos", "há 3 horas". Não diz "agora": a máquina pode já estar sem resposta. */
export function haQuanto(iso?: string | null): string {
  if (!iso) return "nunca";
  const segundos = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (segundos > -45) return "há instantes";
  const minutos = Math.round(segundos / 60);
  if (minutos > -60) return relativo.format(minutos, "minute");
  const horas = Math.round(minutos / 60);
  if (horas > -24) return relativo.format(horas, "hour");
  return relativo.format(Math.round(horas / 24), "day");
}
