const numero = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const relativo = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });

/** 4096 → "4 GB"; 512 → "512 MB"; 0 → "0 GB". */
export function memoria(mb: number): string {
  if (mb === 0) return "0 GB";
  return mb >= 1024 ? `${numero.format(mb / 1024)} GB` : `${numero.format(mb)} MB`;
}

/** Data ISO → "agora", "há 5 minutos", "há 3 horas". */
export function haQuanto(iso?: string | null): string {
  if (!iso) return "nunca";
  const segundos = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (segundos > -45) return "agora";
  const minutos = Math.round(segundos / 60);
  if (minutos > -60) return relativo.format(minutos, "minute");
  const horas = Math.round(minutos / 60);
  if (horas > -24) return relativo.format(horas, "hour");
  return relativo.format(Math.round(horas / 24), "day");
}
