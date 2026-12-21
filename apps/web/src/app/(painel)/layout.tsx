"use client";

import { Gamepad2, Info, LogOut, Server } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { api, SIMULADO, type User } from "@/lib/api";
import styles from "./painel.module.css";

const MENU = [
  { href: "/servidores", label: "Servidores", icon: Gamepad2 },
  { href: "/maquinas", label: "Máquinas", icon: Server },
];

export default function PainelLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User>();

  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch(() => router.replace("/entrar"));
  }, [router]);

  async function sair() {
    await api.logout().catch(() => undefined);
    router.replace("/entrar");
  }

  if (!user) return <div className={styles.boot} aria-busy="true" />;

  return (
    <div className={styles.shell}>
      <header className={styles.top}>
        <Link href="/servidores" className={styles.brand}>
          <Logo />
          Jamalia Cloud
        </Link>
        <div className={styles.user}>
          <span className="muted">{user.username}</span>
          <button type="button" className="btn" onClick={sair}>
            <LogOut />
            Sair
          </button>
        </div>
      </header>

      <nav className={styles.nav} aria-label="Menu principal">
        {MENU.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={styles.link}
            aria-current={pathname.startsWith(href) ? "page" : undefined}
          >
            <Icon />
            {label}
          </Link>
        ))}
      </nav>

      <main className={styles.content}>
        {SIMULADO && (
          <p className="notice notice-info" data-testid="aviso-simulado">
            <Info />
            Máquinas e servidores são dados simulados neste navegador, até a API ter essas rotas. O login é
            real.
          </p>
        )}
        {children}
      </main>
    </div>
  );
}
