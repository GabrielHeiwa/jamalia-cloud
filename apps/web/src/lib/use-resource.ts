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
  // Só a leitura mais nova muda a tela: uma resposta antiga que chega depois é ignorada, e quem
  // esperava por ela recebe o resultado da mais nova.
  const vez = useRef(0);
  const ultima = useRef<Promise<boolean>>(Promise.resolve(true));

  const reload = useCallback(() => {
    const minha = ++vez.current;
    const leitura = (async (): Promise<boolean> => {
      try {
        const novo = await loadRef.current();
        if (minha !== vez.current) return ultima.current;
        setData(novo);
        setError(undefined);
        return true;
      } catch (err) {
        if (minha !== vez.current) return ultima.current;
        if (err instanceof ApiError && err.status === 401) router.replace("/entrar");
        else
          setError(err instanceof ApiError ? err : new ApiError(0, "erro_desconhecido", "Algo deu errado."));
        return false;
      } finally {
        if (minha === vez.current) setLoading(false);
      }
    })();
    ultima.current = leitura;
    return leitura;
  }, [router]);

  useEffect(() => {
    void reload();
    if (!everyMs) return;
    const timer = setInterval(() => void reload(), everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs]);

  return { data, error, loading, reload };
}
