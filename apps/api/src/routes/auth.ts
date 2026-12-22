import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { burnPasswordCheck, hashPassword, verifyPassword } from "../auth/password.js";
import {
  createSession,
  deleteSession,
  findSessionUser,
  SESSION_COOKIE,
  type SessionUser,
} from "../auth/sessions.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { apiError, ErrorBody } from "./errors.js";

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

const Username = Type.String({ minLength: 3, maxLength: 32, pattern: "^[a-zA-Z0-9_.-]+$" });
const NewPassword = Type.String({ minLength: 12, maxLength: 256 });
const UserBody = Type.Object({ id: Type.String(), username: Type.String(), role: Type.String() });
const UserResponse = Type.Object({ user: UserBody });
// Limite contra tentativas repetidas de senha, por IP.
const rateLimit = { max: 10, timeWindow: "1 minute" };

export function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export function requireUser(db: Db) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.cookies[SESSION_COOKIE];
    request.user = token ? await findSessionUser(db, token) : null;
    if (!request.user) return apiError(reply, 401, "nao_autenticado", "Entre no painel para continuar.");
  };
}

export const authRoutes: FastifyPluginAsyncTypebox<{ db: Db; config: Config }> = async (
  app,
  { db, config },
) => {
  app.decorateRequest("user", null);

  async function startSession(reply: FastifyReply, user: SessionUser) {
    const { token, expiresAt } = await createSession(db, user.id, config.sessionTtlHours);
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: config.cookieSecure,
      expires: expiresAt,
    });
    return { user: { id: user.id, username: user.username, role: user.role } };
  }

  async function ownerExists() {
    const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.role, "owner")).limit(1);
    return owner !== undefined;
  }

  app.get("/setup", { schema: { response: { 200: Type.Object({ needed: Type.Boolean() }) } } }, async () => ({
    needed: !(await ownerExists()),
  }));

  app.post(
    "/setup",
    {
      config: { rateLimit },
      schema: {
        body: Type.Object({ setupToken: Type.String(), username: Username, password: NewPassword }),
        response: { 201: UserResponse, 403: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { setupToken, username, password } = request.body;
      if (!sameSecret(setupToken, config.setupToken)) {
        return apiError(reply, 403, "codigo_invalido", "Código de instalação incorreto.");
      }
      if (await ownerExists()) {
        return apiError(reply, 409, "dono_ja_existe", "A conta do dono já foi criada.");
      }
      const passwordHash = await hashPassword(password);
      const [user] = await db
        .insert(users)
        .values({ username: username.toLowerCase(), passwordHash, role: "owner" })
        .onConflictDoNothing()
        .returning({ id: users.id, username: users.username, role: users.role });
      if (!user) return apiError(reply, 409, "dono_ja_existe", "A conta do dono já foi criada.");
      return reply.code(201).send(await startSession(reply, user));
    },
  );

  app.post(
    "/login",
    {
      config: { rateLimit },
      schema: {
        body: Type.Object({
          username: Type.String({ maxLength: 64, pattern: "^[^\\x00]*$" }),
          password: Type.String({ maxLength: 256 }),
        }),
        response: { 200: UserResponse, 401: ErrorBody },
      },
    },
    async (request, reply) => {
      const { username, password } = request.body;
      const [user] = await db.select().from(users).where(eq(users.username, username.toLowerCase())).limit(1);
      if (!user) await burnPasswordCheck(password);
      if (!user || !(await verifyPassword(user.passwordHash, password))) {
        return apiError(reply, 401, "credenciais_invalidas", "Usuário ou senha incorretos.");
      }
      return startSession(reply, user);
    },
  );

  app.post("/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get(
    "/me",
    { preHandler: requireUser(db), schema: { response: { 200: UserResponse, 401: ErrorBody } } },
    async (request) => ({ user: request.user as SessionUser }),
  );
};
