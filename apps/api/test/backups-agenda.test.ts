import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { backupDefaults, prune } from "../src/backups/backups.js";
import {
  dailyRound,
  dailySlot,
  scheduleDefaults,
  startBackupSchedule,
  sweepStuck,
  weekStart,
} from "../src/backups/schedule.js";
import { machines, serverBackups, servers } from "../src/db/schema.js";
import { db, type Harness, prepare, start, stop, wings } from "./apoio-revisoes.js";

// Prazos curtos: o jogo que não confirma o salvamento falha em 200 ms, não em um minuto.
Object.assign(backupDefaults, { pollMs: 5, saveTimeoutMs: 200 });

let h: Harness;
/** Terça, 10 h, no fuso da API. */
const TUESDAY = new Date(2026, 11, 29, 10);
const later = (base: Date, minutes: number) => new Date(base.getTime() + minutes * 60_000);
const BASE = { minecraftVersion: "1.21.4", paperBuild: 232, jarSha256: "2".repeat(64), revision: 1 };
const list = () => db.select().from(serverBackups).orderBy(serverBackups.createdAt);
const key = () => h.config.secretKey ?? Buffer.alloc(0);
const round = (now: Date) => dailyRound(db, key(), 4, now, h.app.log);
const seen = (when: Date | null = new Date()) => db.update(machines).set({ lastSeenAt: when });
const deletes = () => wings.calls.filter((c) => c.startsWith("DELETE /backup/"));
/** Espera o aviso do Wings de mentira marcar o fim de cada cópia. */
async function settled() {
  for (let i = 0; i < 400; i++) {
    const rows = await list();
    if (rows.every((row) => row.status !== "creating")) return rows;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("o backup não terminou");
}

beforeAll(start);
afterEach(async () => {
  await h.app.close();
});
afterAll(stop);

describe("backup diário, quantos ficam e backups presos (E2-07, E2-08)", () => {
  it("a hora do diário e a semana (segunda a domingo) seguem o fuso da API", async () => {
    h = await prepare();
    expect(dailySlot(new Date(2026, 11, 29, 3, 59), 4)).toEqual(new Date(2026, 11, 28, 4));
    expect(dailySlot(new Date(2026, 11, 29, 4), 4)).toEqual(new Date(2026, 11, 29, 4));
    expect(dailySlot(new Date(2026, 11, 29, 23, 59), 0)).toEqual(new Date(2026, 11, 29, 0));
    expect(weekStart(new Date(2026, 11, 29, 10))).toEqual(new Date(2026, 11, 28));
    expect(weekStart(new Date(2027, 0, 3, 23, 59))).toEqual(new Date(2026, 11, 28));
    expect(weekStart(new Date(2027, 0, 4))).toEqual(new Date(2027, 0, 4));
  });

  it("um diário por dia, na hora marcada ou assim que der; o primeiro da semana é também semanal", async () => {
    h = await prepare();
    await seen();
    wings.state = "running";
    await round(TUESDAY); // o das 4 h de hoje não foi feito: faz agora
    let rows = await settled();
    expect(rows.map((r) => [r.kind, r.status, r.weekly, r.savePaused, r.createdAt])).toEqual([
      ["daily", "ready", true, true, TUESDAY],
    ]);
    await round(later(TUESDAY, 60));
    await round(later(TUESDAY, 17 * 60 + 59)); // quarta, 3h59: ainda vale o de terça
    expect(await list()).toHaveLength(1);
    await round(later(TUESDAY, 18 * 60)); // quarta, 4 h
    await settled();
    await round(later(TUESDAY, 6 * 24 * 60)); // segunda seguinte, semana nova
    rows = await settled();
    expect(rows.map((r) => [r.status, r.weekly])).toEqual([
      ["ready", true],
      ["ready", false],
      ["ready", true],
    ]);
  });

  it("diário que falha: tenta de novo depois de 1 h, até 3 vezes no dia; o próximo pronto tira os que falharam", async () => {
    h = await prepare();
    await seen();
    wings.copyFails = true;
    await round(TUESDAY);
    await settled();
    await round(later(TUESDAY, 30));
    expect(await list()).toHaveLength(1);
    await round(later(TUESDAY, 60));
    await settled();
    await round(later(TUESDAY, 120));
    await settled();
    await round(later(TUESDAY, 180));
    const rows = await list();
    expect(rows.map((r) => [r.status, r.failure, r.weekly])).toEqual(
      Array(3).fill(["failed", "copia_falhou", true]),
    );
    wings.copyFails = false;
    await round(later(TUESDAY, 18 * 60));
    await settled();
    await expect.poll(async () => (await list()).map((r) => [r.status, r.weekly])).toEqual([["ready", true]]);
    expect(deletes().sort()).toEqual(rows.map((r) => `DELETE /backup/${r.id}`).sort());
  });

  it("máquina sem sinal há mais de 1 min ou servidor instalando: o diário espera, sem criar nada", async () => {
    h = await prepare();
    wings.calls = [];
    await seen(null);
    await round(TUESDAY);
    await seen(new Date(Date.now() - 2 * 60_000));
    await round(TUESDAY);
    await seen();
    await db.update(servers).set({ state: "installing" });
    await round(TUESDAY);
    expect(await list()).toEqual([]);
    expect(wings.calls.filter((c) => /\/backup|\/commands/.test(c))).toEqual([]);
  });

  it("quantos ficam: 7 diários, 4 semanais, 10 de publicação, 10 antes de voltar, manual sempre", async () => {
    h = await prepare();
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000);
    const ready = (kind: "daily" | "publish" | "before_revert" | "manual", note: string, n: number) => ({
      ...BASE,
      serverId: h.serverId,
      kind,
      note,
      status: "ready" as const,
      createdAt: day(n),
    });
    const failed = (kind: "daily" | "publish" | "before_revert" | "manual", note: string, n: number) => ({
      ...ready(kind, note, n),
      status: "failed" as const,
      failure: "copia_falhou" as const,
    });
    await db.insert(serverBackups).values([
      // Diários do mais novo (d0) ao mais velho (d23); um a cada 5 é semanal.
      ...Array.from({ length: 24 }, (_, i) => ({ ...ready("daily", `d${i}`, 200 - i), weekly: i % 5 === 0 })),
      ...Array.from({ length: 12 }, (_, i) => ready("publish", `p${i}`, 200 - i)),
      ...Array.from({ length: 11 }, (_, i) => ready("before_revert", `r${i}`, 200 - i)),
      ...Array.from({ length: 3 }, (_, i) => ready("manual", `m${i}`, 1 + i)),
      failed("manual", "mf", 1),
      failed("daily", "df", 150), // mais velho que um diário pronto: sai
      failed("publish", "pf", 300), // mais novo que todos os prontos: fica
      failed("before_revert", "rf", 300),
      { ...ready("daily", "dr", 10), restoreStatus: "restoring" as const, restoreStartedAt: new Date() },
    ]);
    const removed = await prune(db, { ...(await h.rows()), key: key() }, h.app.log);
    const notes = (await list()).map((r) => r.note).sort();
    const keep = [
      ...["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d10", "d15", "dr"],
      ...Array.from({ length: 10 }, (_, i) => `p${i}`),
      ...Array.from({ length: 10 }, (_, i) => `r${i}`),
      ...["m0", "m1", "m2", "mf", "pf", "rf"],
    ];
    expect(notes).toEqual(keep.sort());
    expect([removed, deletes().length]).toEqual([19, 19]);
  });

  it("um backup que fica pronto pelo aviso do Wings tira os mais velhos do mesmo tipo", async () => {
    h = await prepare();
    await seen();
    await db.insert(serverBackups).values(
      Array.from({ length: 7 }, (_, i) => ({
        ...BASE,
        serverId: h.serverId,
        kind: "daily" as const,
        status: "ready" as const,
        note: `d${i}`,
        createdAt: later(TUESDAY, -(i + 1) * 24 * 60),
      })),
    );
    await round(TUESDAY);
    await settled();
    await expect
      .poll(async () => (await list()).map((r) => r.note))
      .toEqual(["d5", "d4", "d3", "d2", "d1", "d0", null]);
  });

  it("backup ou restauração sem aviso do Wings por mais de 60 min: vira falha e a gravação do jogo volta", async () => {
    h = await prepare();
    wings.state = "running";
    const now = new Date();
    const old = later(now, -61);
    const recent = later(now, -59);
    const row = (note: string, createdAt: Date) => ({
      ...BASE,
      serverId: h.serverId,
      kind: "daily" as const,
      note,
      createdAt,
    });
    await db.insert(serverBackups).values([
      { ...row("copiando", old), status: "creating", savePaused: true },
      { ...row("restaurando", old), status: "ready", restoreStatus: "restoring", restoreStartedAt: old },
    ]);
    await sweepStuck(db, key(), now, h.app.log);
    let rows = await list();
    expect(rows.map((r) => [r.note, r.status, r.failure, r.restoreStatus])).toEqual([
      ["copiando", "failed", "sem_resposta", null],
      ["restaurando", "ready", null, "failed"],
    ]);
    expect(rows[1]?.restoreFinishedAt).not.toBeNull();
    expect(wings.calls).toContain('POST /commands {"commands":["save-on"]}');

    await db.insert(serverBackups).values([
      { ...row("copiando 2", recent), status: "creating" },
      {
        ...row("restaurando 2", recent),
        status: "ready",
        restoreStatus: "restoring",
        restoreStartedAt: recent,
      },
    ]);
    await sweepStuck(db, key(), now, h.app.log);
    rows = await list();
    expect(rows.slice(2).map((r) => [r.note, r.status, r.restoreStatus])).toEqual([
      ["copiando 2", "creating", null],
      ["restaurando 2", "ready", "restoring"],
    ]);
  });

  it("a agenda roda sozinha a cada intervalo e para quando pedido", async () => {
    h = await prepare();
    await seen(null);
    Object.assign(scheduleDefaults, { intervalMs: 20 });
    const stopSchedule = startBackupSchedule(db, h.config, key(), h.app.log);
    try {
      // Primeiras rodadas com a máquina sem sinal: nada. O diário sai numa rodada seguinte.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await list()).toEqual([]);
      await seen();
      await expect
        .poll(async () => (await list()).map((r) => [r.kind, r.status]), { timeout: 5000 })
        .toEqual([["daily", "ready"]]);
    } finally {
      stopSchedule();
      Object.assign(scheduleDefaults, { intervalMs: 60_000 });
    }
  });
});
