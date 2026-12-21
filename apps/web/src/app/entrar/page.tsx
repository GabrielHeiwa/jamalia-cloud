"use client";

import { CircleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ErroAoCarregar } from "@/components/carregando";
import { Logo } from "@/components/logo";
import { ApiError, api } from "@/lib/api";
import styles from "./entrar.module.css";

type Mode = "checking" | "setup" | "login";

const asApiError = (err: unknown) =>
  err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado. Tente de novo.");

export default function EntrarPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("checking");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [offline, setOffline] = useState<ApiError>();

  // 401 é o normal aqui (ainda sem sessão). Outro erro, como o banco fora (503), aparece com "Tentar de novo".
  const verificar = useCallback(async () => {
    setOffline(undefined);
    setMode("checking");
    try {
      await api.me();
      return router.replace("/servidores");
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) return setOffline(asApiError(err));
    }
    try {
      setMode((await api.setupNeeded()) ? "setup" : "login");
    } catch (err) {
      setOffline(asApiError(err));
    }
  }, [router]);

  useEffect(() => {
    void verificar();
  }, [verificar]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "");
    setError("");
    if (mode === "setup" && value("password") !== value("confirm")) {
      return setError("As duas senhas não são iguais.");
    }
    setSending(true);
    try {
      if (mode === "setup") {
        await api.setup({
          setupToken: value("setupToken").trim(),
          username: value("username"),
          password: value("password"),
        });
      } else {
        await api.login(value("username"), value("password"));
      }
      router.replace("/servidores");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Algo deu errado. Tente de novo.");
      setSending(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.brand}>
        <Logo size={28} />
        <span>Jamalia Cloud</span>
      </div>
      <section className={`panel ${styles.card}`} aria-busy={mode === "checking" && !offline}>
        {offline ? (
          <ErroAoCarregar error={offline} onRetry={() => void verificar()} />
        ) : mode === "checking" ? (
          <div className={styles.loading}>
            <span className="skeleton" style={{ width: "60%" }} />
            <span className="skeleton" />
            <span className="skeleton" />
          </div>
        ) : (
          <form onSubmit={submit} className={styles.form}>
            <div className={styles.head}>
              <h1>{mode === "setup" ? "Crie a conta do dono" : "Entrar no painel"}</h1>
              <p className="muted">
                {mode === "setup"
                  ? "É o primeiro acesso. Esta conta controla todas as máquinas e servidores."
                  : "Use o usuário e a senha do dono."}
              </p>
            </div>

            {mode === "setup" && (
              <div className="field">
                <label htmlFor="setupToken">Código de instalação</label>
                <input id="setupToken" name="setupToken" className="input mono" required autoComplete="off" />
                <span className="hint">
                  Está no arquivo <span className="mono">.env</span>, na linha{" "}
                  <span className="mono">JAMALIA_SETUP_TOKEN</span>.
                </span>
              </div>
            )}

            <div className="field">
              <label htmlFor="username">Usuário</label>
              <input
                id="username"
                name="username"
                className="input"
                required
                minLength={mode === "setup" ? 3 : 1}
                maxLength={32}
                pattern={mode === "setup" ? "[a-zA-Z0-9_.\\-]+" : undefined}
                autoComplete="username"
              />
              {mode === "setup" && <span className="hint">Letras, números, ponto, traço ou sublinhado.</span>}
            </div>

            <div className="field">
              <label htmlFor="password">Senha</label>
              <input
                id="password"
                name="password"
                type="password"
                className="input"
                required
                minLength={mode === "setup" ? 12 : 1}
                autoComplete={mode === "setup" ? "new-password" : "current-password"}
              />
              {mode === "setup" && <span className="hint">Pelo menos 12 caracteres.</span>}
            </div>

            {mode === "setup" && (
              <div className="field">
                <label htmlFor="confirm">Repita a senha</label>
                <input
                  id="confirm"
                  name="confirm"
                  type="password"
                  className="input"
                  required
                  autoComplete="new-password"
                />
              </div>
            )}

            {error && (
              <p className="notice notice-error" role="alert">
                <CircleAlert />
                {error}
              </p>
            )}

            <button type="submit" className="btn btn-primary" disabled={sending}>
              {sending ? "Aguarde…" : mode === "setup" ? "Criar conta e entrar" : "Entrar"}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
