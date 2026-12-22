import { type NextRequest, NextResponse } from "next/server";

/**
 * O painel e a API ficam no mesmo endereço para o cookie de sessão (SameSite=Strict) funcionar:
 * tudo em /api/v1 é repassado para a API. O endereço é lido ao iniciar, não no build.
 */
export function proxy(request: NextRequest) {
  const apiUrl = process.env.JAMALIA_API_URL ?? "http://127.0.0.1:8130";
  const target = new URL(request.nextUrl.pathname + request.nextUrl.search, apiUrl);
  return NextResponse.rewrite(target);
}

export const config = { matcher: "/api/v1/:path*" };
