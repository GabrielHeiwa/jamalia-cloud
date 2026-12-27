// Exclusivo do scripts/e2e-web.sh, sem serviços externos. Banco temporário, API e painel compilados.
// Wings de teste do CI. A configuração de jogo só existe no mapa do simulador.
import { test, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
test.use({ trace:"off", video:"off", screenshot:"off" });
test("QA 04 • duas sessões independentes, sem mudança no disco", async ({page,context,baseURL,playwright})=>{
  test.setTimeout(120000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const wingPort=Number(process.env.JAMALIA_E2E_WINGS_PORT);
  expect(wingPort).toBeGreaterThan(30000);
  const wings="http://127.0.0.1:"+wingPort+"/e2e/";
  const http=context.request;
  const pwd=randomBytes(24).toString("hex");
  const setup=await http.post("/api/v1/auth/setup",{data:{
    username:"revisor",password:pwd,setupToken:process.env.JAMALIA_E2E_SETUP_TOKEN
  }});
  expect(setup.status()).toBe(201);
  const m=await http.post("/api/v1/machines",{data:{
    name:"Máquina QA",address:"203.0.113.10",wingsHost:"127.0.0.1",wingsPort:wingPort,sftpPort:2022,dataDir:"/srv/qa"
  }});
  expect(m.status()).toBe(201);
  const {machine,wingsConfig}=await m.json();
  expect((await fetch(wings+"config",{method:"POST",body:wingsConfig})).status).toBe(204);
  const created=await http.post("/api/v1/servers",{data:{machineId:machine.id,name:"Revisões QA",
    minecraftVersion:"1.21.4",port:48297,memoryMb:1024,eulaAccepted:true}});
  expect(created.status()).toBe(202);
  const {id}=await created.json();
  const path="/api/v1/servers/"+id;
  const view="/servidores/"+id;
  const get=async(s:string)=>(await http.get(path+s)).json();
  const file=wings+"arquivo?"+new URLSearchParams({uuid:id,file:"/server.properties"});
  const setFile=(value:string)=>fetch(file,{method:"POST",body:"motd=base\nmax-players="+value+"\n"});
  const restarts=async()=>(await (await fetch(wings+"pedidos")).json()).filter((p:{action:string})=>p.action==="restart").length;
  await setFile("18");
  await expect.poll(async()=>(await get("")).state,{timeout:18000}).toBe("running");
  const rev=async()=>(await get("/revisions")).currentRevision;
  const btn=(name:string)=>page.getByRole("button",{name,exact:true});

  const other=await playwright.request.newContext({baseURL});
  try {
    expect((await other.get(path+"/revisions")).status()).toBe(401);
    expect((await other.post("/api/v1/auth/login",{data:{username:"revisor",password:pwd}})).status()).toBe(200);
    const signal=(v:string)=>fetch(wings+"arquivo?"+new URLSearchParams({uuid:id,file:"/qa-falhar"}),{method:"POST",body:v});
    const pendente=async(client:typeof http,cpu:number)=>{
      const {memoryMb,minecraftVersion,properties}=(await (await client.get(path+"/draft")).json()).config;
      const dr=await client.put(path+"/draft",{data:{memoryMb,minecraftVersion,properties,cpuPercent:cpu}});
      const {baseRevision,version,needs}=await dr.json();
      expect(needs).toBe("live");
      const r=await client.post(path+"/draft/publish",{data:{baseRevision,version}});
      expect(r.status()).toBe(502);
    };
    await signal("sim");
    await pendente(http,125);
    await page.goto(view+"/revisoes");
    await expect(page.getByText(/A revisão 2 foi publicada, mas ainda não chegou/)).toBeVisible();
    await pendente(other,150);
    expect(await rev()).toBe(3);
    await signal("não");
    await expect(page.getByText(/A revisão 2 foi publicada, mas ainda não chegou/)).toBeVisible();
    const pending=page.waitForResponse(r=>r.url().endsWith("/revisions/apply"));
    await btn("Aplicar de novo").click();
    const res=await pending;
    const payload=await res.json();
    if(res.status()===200)await expect(page.getByText(/Revisão [0-9]+ aplicada/)).toBeVisible();
    const wrong=await page.getByText(/Revisão 2 aplicada/).isVisible();
    const real=await get("/revisions");
    await page.screenshot({path:process.env.QA_OUT+"/10-duas-sessoes.png",fullPage:true});
    console.log("QA 2 sessões. Sem sessão 401, login separado 200. A viu 2, B criou 3. HTTP",res.status(),"resposta",payload.revision?.number,"aplicada",real.appliedRevision,"tela diz 2 aplicada",wrong,"reinícios",await restarts());
    expect([res.status(),real.appliedRevision,wrong]).toEqual([409,1,false]);
  } finally { await other.dispose(); }
});
