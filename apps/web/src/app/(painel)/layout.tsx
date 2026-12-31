"use client";

import { Gamepad2, LogOut, Server } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { Logo } from "@/components/logo";
import { ApiError, api, semApi, type User } from "@/lib/api";
import styles from "./painel.module.css";

const MENU = [
  { href: "/servidores", label: "Servidores", icon: Gamepad2 },
  { href: "/maquinas", label: "Máquinas", icon: Server },
];

export default function PainelLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<User>();
  const [bootError, setBootError] = useState<ApiError>();

  // Só a sessão vencida (401) leva ao login. Banco fora (503) ou rede caída mostram o erro com "Tentar de novo".
  // `limpar` tira o aviso enquanto lê; a tentativa automática deixa o aviso na tela até a API responder.
  // Cada leitura tem um número e só a última começada vale: a resposta atrasada de uma anterior (a
  // automática que ainda corria quando a pessoa tocou em Tentar de novo) não muda a tela, não agenda outra
  // tentativa e não leva ao login.
  const vez = useRef(0);
  const carregarConta = useCallback(
    (limpar = true) => {
      const minha = ++vez.current;
      if (limpar) setBootError(undefined);
      api
        .me()
        .then((conta) => {
          if (minha !== vez.current) return;
          setUser(conta);
          setBootError(undefined);
        })
        .catch((err) => {
          if (minha !== vez.current) return;
          if (err instanceof ApiError && err.status === 401) return router.replace("/entrar");
          setBootError(
            err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado."),
          );
        });
    },
    [router],
  );

  useEffect(() => carregarConta(), [carregarConta]);

  // Sem alcançar a API, tenta de novo sozinho 5 s depois de cada falha, até ela responder.
  useEffect(() => {
    if (!semApi(bootError)) return;
    const timer = setTimeout(() => carregarConta(false), 5_000);
    return () => clearTimeout(timer);
  }, [bootError, carregarConta]);

  async function sair() {
    await api.logout().catch(() => undefined);
    router.replace("/entrar");
  }

  if (!user) {
    return (
      <div className={styles.boot} aria-busy={!bootError}>
        {bootError && <ErroAoCarregar error={bootError} onRetry={() => carregarConta()} />}
      </div>
    );
  }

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

      <main className={styles.content}>{children}</main>
    </div>
  );
}
