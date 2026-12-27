// Executar em apps/api/test somente no jamalia_test descartável do CI. prepare() limpa o banco.
// O relógio da corrida é controlado nas fronteiras externas. As gravações no PostgreSQL e no Git são reais.
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { machines, servers } from "../src/db/schema.js";
import { RevisionRepos } from "../src/revisions/git.js";
import { db, prepare, start, stop, wings, type Harness } from "./apoio-revisoes.js";
let h: Harness;
beforeAll(start);
afterAll(stop);
afterEach(async () => {
  vi.restoreAllMocks();
  if (h) await h.app.close();
});
const post = (id: string, path: string, payload: object) =>
  h.app.inject({ method: "POST", url: "/api/v1/servers/" + id + path, cookies: h.cookies, payload });
const get = async (path: string) => (await h.api("GET", path)).json();
const save = async (id: string, memoryMb: number, extra: object = {}) => {
  const r = await h.app.inject({
    method: "PUT", url: "/api/v1/servers/" + id + "/draft", cookies: h.cookies,
    payload: { minecraftVersion: "1.21.4", memoryMb, properties: { motd: "base" }, ...extra },
  });
  expect(r.statusCode).toBe(200);
  const { baseRevision, version } = r.json();
  return { baseRevision, version };
};
const publish = (id: string, draft: object) => post(id, "/draft/publish", draft);
const total = async () => (await db.select().from(servers)).reduce((s, r) => s + r.memoryMb, 0);
const setup = async (capacity = 6144) => {
  h = await prepare("motd=base\n");
  const { server } = await h.rows();
  await db.update(machines).set({ memoryTotalMb: capacity });
  const [other] = await db.insert(servers)
    .values({ ...server, id: undefined, port: 25602, name: "B" }).returning();
  if (!other) throw new Error("B");
  return [h.serverId, other.id] as const;
};
const state = async () => {
  const { currentRevision, appliedRevision } = await get("/revisions");
  return [currentRevision, appliedRevision, await total()];
};
const restarts = () => wings.calls.filter((v) => v.includes("restart")).length;
const gitCount = () => Number(execFileSync("git", ["-C", join(h.config.revisionsDir, h.serverId),
  "rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim());

it("B11 compara a pendência com uma publicação nova, recusa sem efeitos e recupera após liberar RAM", async () => {
  const [a,b] = await setup();
  const d = await save(a,4096);
  wings.failing.add("/sync");
  const failed = await publish(a,d);
  wings.failing.clear();
  expect(failed.statusCode).toBe(502);
  expect((await publish(b,await save(b,4096))).statusCode).toBe(201);
  const before = await state();
  wings.calls = [];
  const retry = await post(a,"/revisions/apply",{});
  const after = await state();
  const fresh = await publish(a,await save(a,4096,{cpuPercent:125}));
  const last = await state();
  const writes = wings.calls.filter(c => c.startsWith("POST")).length;
  console.log("QA B11 antes",before,"repetir",retry.statusCode,retry.json().error,after,
    "nova",fresh.statusCode,fresh.json().error,last,"escritas Wings",writes,"commits",gitCount());
  expect([retry.statusCode,retry.json().error]).toEqual([409,"memoria_insuficiente"]);
  expect([fresh.statusCode,fresh.json().error]).toEqual([409,"memoria_insuficiente"]);
  expect([before,after,last]).toEqual(Array(3).fill([2,1,6144]));
  expect([writes,gitCount()]).toEqual([0,2]);
  expect((await publish(b,await save(b,2048))).statusCode).toBe(201);
  const ok = await post(a,"/revisions/apply",{});
  console.log("QA B11 após liberar",ok.statusCode,await state(),"commits",gitCount());
  expect([ok.statusCode,await state(),gitCount()]).toEqual([200,[2,2,6144],2]);
});

it("B11 duas novas tentativas ao mesmo tempo não reservam a mesma sobra",async()=>{
  const [a,b]=await setup();
  wings.failing.add("/sync");
  for(const id of [a,b]) expect((await publish(id,await save(id,4096))).statusCode).toBe(502);
  wings.failing.clear();
  const rs=await Promise.all([a,b].map(id=>post(id,"/revisions/apply",{})));
  const codes=rs.map(r=>r.statusCode).sort();
  console.log("QA B11 simultâneas",codes,"reservado",await total());
  expect([codes,await total()]).toEqual([[200,409],6144]);
});

it("B5 reduzir A e falhar depois de B pedir a mesma memória não excede a capacidade", async () => {
  const [a,b] = await setup(4096);
  const x=await save(a,1024), y=await save(b,3072);
  const real=globalThis.fetch;
  let br=0, mid=0;
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init)=>{
    if(String(input).includes(a+"/sync")){
      mid=await total();
      br=(await publish(b,y)).statusCode;
      return new Response(null,{status:503});
    }
    return real(input,init);
  });
  const ar=await publish(a,x);
  console.log("QA redução+falha A",ar.statusCode,"soma antes de B",mid,"B",br,
    "final",await total(),"capacidade 4096");
  expect(ar.statusCode).toBe(502);
  expect(await total()).toBeLessThanOrEqual(4096);
});

it("B5 redução numa reinstalação que falha depois da publicação de B", async () => {
  const [a,b]=await setup(4096);
  const x=await save(a,1024,{minecraftVersion:"26.1"});
  const y=await save(b,3072);
  const ar=await publish(a,x);
  expect(ar.json().applied).toBe("reinstalling");
  const mid=await total();
  const br=await publish(b,y);
  const ack=await h.remote("POST","/servers/"+a+"/install",{successful:false,reinstall:true});
  console.log("QA reinstalação A",ar.statusCode,"soma antes de B",mid,"B",br.statusCode,"callback",ack.statusCode,
    "A voltou a",(await h.rows()).server.memoryMb,"final",await total(),"capacidade 4096");
  expect((await h.rows()).server.memoryMb).toBe(2048);
  expect(await total()).toBeLessThanOrEqual(4096);
});

it("B5 a criação de um servidor também disputa a reserva com publicar",async()=>{
  h=await prepare("motd=base\n");
  const {server}=await h.rows();
  await db.update(machines).set({memoryTotalMb:4096});
  const x=await save(h.serverId,3072);
  const real=globalThis.fetch;
  let ar=0;
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init)=>{
    if(!ar && String(input).includes("/v3/projects/paper/versions"))
      ar=(await publish(h.serverId,x)).statusCode;
    return real(input,init);
  });
  const br=await h.app.inject({method:"POST",url:"/api/v1/servers",cookies:h.cookies,
    payload:{name:"Novo",machineId:server.machineId,memoryMb:2048,port:25602,minecraftVersion:"1.21.4",eulaAccepted:false}});
  console.log("QA nova máquina de jogo B",br.statusCode,"publicação A",ar,"final",await total(),"capacidade 4096");
  expect(ar).toBe(201);
  expect(await total()).toBeLessThanOrEqual(4096);
});

it("B9 o histórico não perde a revisão 1 se a pasta sumir durante a reconstrução da 2", async () => {
  h=await prepare("motd=base\n");const id=h.serverId;
  expect((await publish(id,await save(id,2048,{cpuPercent:125}))).statusCode).toBe(201);
  const d=await save(id,2048,{cpuPercent:150});
  const dir=join(h.config.revisionsDir,id);
  expect(gitCount()).toBe(2);
  renameSync(dir,dir+".original");
  const real=RevisionRepos.prototype.commit;
  let moved=0;
  vi.spyOn(RevisionRepos.prototype,"commit").mockImplementation(async function(this:RevisionRepos,...args){
    if(args[2].number===2 && !moved){renameSync(dir,dir+".parcial");moved++;}
    return real.apply(this,args);
  });
  const res=await publish(id,d);
  const nr=(await get("/revisions")).revisions.length;
  const ng=res.statusCode===201?gitCount():null;
  console.log("QA reconstrução HTTP",res.statusCode,"Git",ng,"banco",nr,"trocas internas",moved);
  if(res.statusCode===201){
    const next=await publish(id,await save(id,2048,{cpuPercent:175}));
    console.log("QA próxima gravação HTTP",next.statusCode,"Git",gitCount(),"banco",(await get("/revisions")).revisions.length);
  }
  expect((res.statusCode===503&&nr===2)||(res.statusCode===201&&ng===nr)).toBe(true);
});

it("B9 prévia sem reinício, disco já divergente e uma leitura indisponível na confirmação",async()=>{
  h=await prepare("motd=base\n");wings.state="running";
  const d=await save(h.serverId,2048,{cpuPercent:125});
  const before=await get("/draft");
  expect([before.needs,before.reasons]).toEqual(["live",[]]);
  wings.disk.set("server.properties","motd=outro\n");
  const real=globalThis.fetch;let reads=0;
  vi.spyOn(globalThis,"fetch").mockImplementation((i,o)=>String(i).includes("/files/contents")&&++reads===1
    ?Promise.resolve(new Response(null,{status:503})):real(i,o));
  const r=await publish(h.serverId,d);
  console.log("QA falha de leitura ao confirmar, prévia",before.needs,"avisos",before.reasons.length,
    "HTTP",r.statusCode,"efeito",r.json().applied,"reinícios",restarts(),"commits",gitCount());
  expect([restarts(),gitCount()]).toEqual([0,1]);
  expect(r.statusCode).toBeGreaterThanOrEqual(400);
});

it("B11 uma pendência de CPU com novo efeito precisa de confirmação antes de reiniciar",async()=>{
  h=await prepare("motd=base\n");wings.state="running";
  const d=await save(h.serverId,2048,{cpuPercent:125});
  const before=await get("/draft");
  expect(before.needs).toBe("live");
  wings.failing.add("/sync");
  const r=await publish(h.serverId,d);
  expect(r.statusCode).toBe(502);wings.failing.clear();
  wings.disk.set("server.properties","motd=outro\n");
  const retry=await post(h.serverId,"/revisions/apply",{});
  console.log("QA nova tentativa, prévia",before.needs,"falha",r.statusCode,"repetir",retry.statusCode,
    "efeito",retry.json().applied,"reinícios",restarts(),"revisões e soma",await state());
  expect([retry.statusCode,restarts()]).toEqual([409,0]);
});

it("B9 o mesmo problema de leitura na confirmação de Voltar não permite reinício silencioso",async()=>{
  h=await prepare("motd=base\n");wings.state="running";
  const id=h.serverId;
  expect((await publish(id,await save(id,2048,{cpuPercent:125}))).statusCode).toBe(201);
  const preview=await get("/revisions/1/diff");
  expect([preview.needs,preview.reasons]).toEqual(["live",[]]);
  wings.disk.set("server.properties","motd=outro\n");
  const real=globalThis.fetch;let reads=0;
  vi.spyOn(globalThis,"fetch").mockImplementation((i,o)=>String(i).includes("/files/contents")&&++reads===1
    ?Promise.resolve(new Response(null,{status:503})):real(i,o));
  const res=await post(id,"/revisions/1/restore",{baseRevision:2,version:preview.version});
  console.log("QA Voltar após leitura indisponível, prévia",preview.needs,"avisos",preview.reasons.length,
    "HTTP",res.statusCode,"efeito",res.json().applied,"reinícios",restarts(),"commits",gitCount());
  expect([restarts(),gitCount()]).toEqual([0,2]);
  expect(res.statusCode).toBeGreaterThanOrEqual(400);
});

it("B11 pendência e publicação simultâneas disputam a última reserva",async()=>{
  const [a,b]=await setup();
  wings.failing.add("/sync");
  expect((await publish(a,await save(a,4096))).statusCode).toBe(502);
  wings.failing.clear();
  const prep=await save(b,4096);
  const [one,two]=await Promise.all([post(a,"/revisions/apply",{}),publish(b,prep)]);
  console.log("QA B11 repetir e publicar",one.statusCode,two.statusCode,"reservado",await total());
  expect([[200,409],[409,201]]).toContainEqual([one.statusCode,two.statusCode]);
  expect(await total()).toBe(6144);
});
