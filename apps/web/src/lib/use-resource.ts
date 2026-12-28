"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

type Resource<T> = { data?: T; error?: ApiError; loading: boolean; reload: () => Promise<boolean> };

/**
 * Busca um dado da API, recarrega a cada `everyMs` (se pedido) e leva ao login quando a sessão acaba.
 * `reload` diz se a leitura deu certo: quando falha, `data` continua sendo a da leitura anterior.
 */
export function useResource<T>(load: () => Promise<T>, everyMs?: number): Resource<T> {
  const router = useRouter();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  // Cada leitura tem um número. Uma resposta só é ignorada quando uma leitura começada depois dela já
  // mudou a tela, e quem esperava por ela recebe o resultado dessa mais nova. Uma leitura que só
  // começou não conta: com a resposta mais lenta que o intervalo, a tela continua atualizando.
  const vez = useRef(0);
  const aplicada = useRef({ vez: 0, ok: true });

  const reload = useCallback(async (): Promise<boolean> => {
    const minha = ++vez.current;
    try {
      const novo = await loadRef.current();
      if (minha < aplicada.current.vez) return aplicada.current.ok;
      aplicada.current = { vez: minha, ok: true };
      setData(novo);
      setError(undefined);
      return true;
    } catch (err) {
      if (minha < aplicada.current.vez) return aplicada.current.ok;
      aplicada.current = { vez: minha, ok: false };
      if (err instanceof ApiError && err.status === 401) router.replace("/entrar");
      else setError(err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado."));
      return false;
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void reload();
    if (!everyMs) return;
    const timer = setInterval(() => void reload(), everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs]);

  return { data, error, loading, reload };
}
