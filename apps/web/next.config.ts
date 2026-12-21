import type { NextConfig } from "next";

const config: NextConfig = {
  // Gera um servidor Node enxuto em .next/standalone, usado na imagem Docker.
  output: "standalone",
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
