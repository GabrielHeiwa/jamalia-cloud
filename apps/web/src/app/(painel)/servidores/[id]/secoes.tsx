import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./servidor.module.css";

const links = [
  ["", "Resumo"],
  ["/console", "Console"],
  ["/arquivos", "Arquivos"],
  ["/jogadores", "Jogadores"],
  ["/configuracoes", "Configurações"],
  ["/revisoes", "Revisões"],
  ["/backups", "Backups"],
] as const;

export function Secoes({ id }: { id: string }) {
  const path = usePathname();
  return (
    <nav aria-label="Servidor" className={styles.sections}>
      {links.map(([suffix, label]) => {
        const href = `/servidores/${encodeURIComponent(id)}${suffix}`;
        return (
          <Link key={suffix} href={href} aria-current={path === href ? "page" : undefined}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
