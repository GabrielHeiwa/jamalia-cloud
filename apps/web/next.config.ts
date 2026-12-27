import type { NextConfig } from "next";

// Tudo vem do próprio painel: nada de scripts, imagens ou conexões de outros sites, nem o painel dentro de iframe.
// O Next precisa de script inline para hidratar; "unsafe-eval" só no modo de desenvolvimento (recarga automática).
const dev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  // Gera um servidor Node enxuto em .next/standalone, usado na imagem Docker.
  output: "standalone",
  experimental: {
    // Até 100 MiB de arquivos mais o envelope multipart.
    proxyClientMaxBodySize: 101 * 1024 * 1024,
    // Publicar e voltar esperam o servidor reiniciar (a API desiste em 3 minutos). O padrão do Next
    // corta o repasse para a API em 30 s, e a tela daria erro com a revisão já publicada.
    proxyTimeout: 4 * 60_000,
  },
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default config;
