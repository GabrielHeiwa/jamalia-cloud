import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { sessions, users } from "../src/db/schema.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Defina DATABASE_URL (use scripts/ci-local.sh)");

const setupToken = "codigo-de-teste-com-mais-de-24-caracteres";
const config = loadConfig({ DATABASE_URL: databaseUrl, SETUP_TOKEN: setupToken, LOG_LEVEL: "silent" });
const { db, pool } = createDb(databaseUrl);
const owner = { username: "Heiwa", password: "uma senha bem comprida" };
let app: FastifyInstance;

function sessionCookie(response: { cookies: { name: string; value: string }[] }): Record<string, string> {
  const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
  return cookie ? { [SESSION_COOKIE]: cookie.value } : {};
}

const setup = (body: object) =>
  app.inject({ method: "POST", url: "/api/v1/auth/setup", payload: { setupToken, ...owner, ...body } });
const login = (username: string, password: string) =>
  app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
const me = (cookies: Record<string, string>) =>
  app.inject({ method: "GET", url: "/api/v1/auth/me", cookies });

beforeAll(async () => {
  await runMigrations(db);
});

beforeEach(async () => {
  await db.execute(sql`truncate table ${users} cascade`);
  app = await buildApp({ config, db });
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await pool.end();
});

describe("primeiro acesso", () => {
  it("pede a criação do dono enquanto ele não existe", async () => {
    expect((await app.inject("/api/v1/auth/setup")).json()).toEqual({ needed: true });
    expect((await setup({})).statusCode).toBe(201);
    expect((await app.inject("/api/v1/auth/setup")).json()).toEqual({ needed: false });
  });

  it("cria o dono com hash argon2id, já abre a sessão e usa cookie seguro", async () => {
    const response = await setup({});
    expect(response.statusCode).toBe(201);
    expect(response.json().user).toMatchObject({ username: "heiwa", role: "owner" });

    const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict", secure: true, path: "/" });

    const [saved] = await db.select().from(users);
    expect(saved?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(saved?.passwordHash).not.toContain(owner.password);
    expect((await me(sessionCookie(response))).json().user.username).toBe("heiwa");
  });

  it("recusa código de instalação errado", async () => {
    const response = await setup({ setupToken: "errado" });
    expect(response.statusCode).toBe(403);
    expect(await db.select().from(users)).toHaveLength(0);
  });

  it("recusa senha curta e nome com caracteres inválidos", async () => {
    expect((await setup({ password: "curta" })).statusCode).toBe(400);
    expect((await setup({ username: "nome com espaço" })).statusCode).toBe(400);
  });

  it("não cria um segundo dono, nem com pedidos ao mesmo tempo", async () => {
    const results = await Promise.all([setup({}), setup({ username: "outro" }), setup({ username: "mais" })]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect((await setup({ username: "depois" })).statusCode).toBe(409);
    expect(await db.select().from(users)).toHaveLength(1);
  });
});

describe("login e logout", () => {
  beforeEach(async () => {
    await setup({});
  });

  it("entra com usuário e senha certos, sem diferenciar maiúsculas no usuário", async () => {
    const response = await login("HEIWA", owner.password);
    expect(response.statusCode).toBe(200);
    expect((await me(sessionCookie(response))).statusCode).toBe(200);
  });

  it("dá a mesma resposta para senha errada e usuário que não existe", async () => {
    const wrongPassword = await login(owner.username, "senha errada qualquer");
    const unknownUser = await login("ninguem", owner.password);
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownUser.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownUser.json());
    expect(sessionCookie(wrongPassword)).toEqual({});
  });

  it("sai da conta e invalida o cookie antigo", async () => {
    const cookies = sessionCookie(await login(owner.username, owner.password));
    const logout = await app.inject({ method: "POST", url: "/api/v1/auth/logout", cookies });
    expect(logout.statusCode).toBe(204);
    expect((await me(cookies)).statusCode).toBe(401);
  });

  it("recusa sessão vencida, cookie inventado e pedido sem cookie", async () => {
    const cookies = sessionCookie(await login(owner.username, owner.password));
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await me(cookies)).statusCode).toBe(401);
    expect((await me({ [SESSION_COOKIE]: "inventado" })).statusCode).toBe(401);
    expect((await me({})).json()).toMatchObject({ error: "nao_autenticado" });
  });

  it("guarda só o hash do token da sessão no banco", async () => {
    const cookies = sessionCookie(await login(owner.username, owner.password));
    const token = cookies[SESSION_COOKIE] ?? "";
    expect(await db.select().from(sessions).where(eq(sessions.id, token))).toHaveLength(0);
  });

  it("bloqueia tentativas repetidas de senha", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await login(owner.username, `errada ${i}`)).statusCode);
    expect(codes.slice(0, 10).every((code) => code === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("configuração", () => {
  it("exige SETUP_TOKEN longo", () => {
    expect(() => loadConfig({ DATABASE_URL: "postgres://x" })).toThrow("SETUP_TOKEN");
    expect(() => loadConfig({ DATABASE_URL: "postgres://x", SETUP_TOKEN: "curto" })).toThrow("24");
  });
});
