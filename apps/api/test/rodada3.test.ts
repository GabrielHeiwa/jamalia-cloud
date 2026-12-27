// Apenas no PostgreSQL descartável local do ci-local. prepare() esvazia as tabelas.
import {beforeAll,afterAll,afterEach,it,vi,expect} from 'vitest';
import {start,stop,db,wings,prepare,type Harness} from './apoio-revisoes.js';
import {servers,machines} from '../src/db/schema.js';
import {RevisionRepos} from '../src/revisions/git.js';
import {join} from 'node:path';
import {renameSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
let h:Harness;
beforeAll(start);
afterAll(stop);
afterEach(async()=>{vi.restoreAllMocks(); await h?.app.close()});
const api=(id:string,method:'POST'|'PUT'|'GET',path:string,payload?:object)=>
 h.app.inject({method,url:'/api/v1/servers/'+id+path,cookies:h.cookies,...(payload?{payload}:{})});
const draft=async (id:string,extra:object={})=>{
 const r=await api(id,'PUT','/draft',{minecraftVersion:'1.21.4',memoryMb:4096,properties:{motd:'base'},...extra});
 expect(r.statusCode).toBe(200);
 const {baseRevision,version}=r.json();return {baseRevision,version};
};
const publish=(id:string,data:object)=>api(id,'POST','/draft/publish',data);
async function two(){
 h=await prepare('motd=base\n');
 const {server}=await h.rows();
 await db.update(machines).set({memoryTotalMb:6144});
 const [b]=await db.insert(servers).values({...server,id:undefined,port:25602,name:'Outro servidor'}).returning();
 if(!b) throw new Error('faltou segundo servidor');
 return [h.serverId,b.id] as const;
}
const total=async()=>(await db.select().from(servers)).reduce((sum,s)=>sum+s.memoryMb,0);
it('42 controle, recusa aumentar B depois de A consumir a reserva',async()=>{
 const [a,b]=await two();const x=await draft(a),y=await draft(b);
 const ar=await publish(a,x),br=await publish(b,y);
 console.log('PROVA sequência',ar.statusCode,br.statusCode,br.json().error,await total());
 expect(ar.statusCode).toBe(201);expect(br.statusCode).toBe(409);expect(await total()).toBe(6144);
});
it('42 aplicar de novo respeita a memória livre atual',async()=>{
 const [a,b]=await two();const x=await draft(a),y=await draft(b);
 wings.down=true;const ar=await publish(a,x);wings.down=false;
 expect(ar.statusCode).toBe(502);
 const br=await publish(b,y);expect(br.statusCode).toBe(201);expect(await total()).toBe(6144);
 const retry=await api(a,'POST','/revisions/apply',{});
 console.log('PROVA pendência A',ar.statusCode,'B',br.statusCode,'repetição A',retry.statusCode,'reservado',await total(),'total 6144');
 expect(await total()).toBeLessThanOrEqual(6144);expect(retry.statusCode).toBe(409);
});
it('42 duas publicações na mesma máquina não excedem a memória',async()=>{
 const [a,b]=await two(); const x=await draft(a),y=await draft(b);
 const rs=await Promise.all([publish(a,x),publish(b,y)]);
 console.log('PROVA simultâneas',rs.map(r=>r.statusCode),'reservado',await total(),'total 6144');
 expect(await total()).toBeLessThanOrEqual(6144);expect(rs.map(r=>r.statusCode).sort()).toEqual([201,409]);
});
it('35/37 volume ausente entre conferir e escrever não dá sucesso parcial',async()=>{
 h=await prepare('motd=base\n');const d=await draft(h.serverId);
 const dir=join(h.config.revisionsDir,h.serverId);
 const real=RevisionRepos.prototype.has;
 vi.spyOn(RevisionRepos.prototype,'has').mockImplementationOnce(function(this:RevisionRepos,id:string){
  const ok=real.call(this,id);expect(ok).toBe(true);renameSync(dir,dir+'.antes');return ok;
 });
 const r=await publish(h.serverId,d);
 const nr=(await h.api('GET','/revisions')).json().revisions.length;
 const ng=r.statusCode===201?Number(execFileSync('git',['-C',dir,'rev-list','--count','HEAD'],{encoding:'utf8'})):null;
 console.log('PROVA troca durante a gravação',r.statusCode,'Git',ng,'banco',nr);
 expect((r.statusCode===503&&nr===1)||(r.statusCode===201&&ng===nr)).toBe(true);
});
it('38/49 a prévia de volta avisa se uma gravação parcial vai exigir reinício', async()=>{
 h=await prepare('motd=base\n');wings.state='running';
 const d=await draft(h.serverId,{memoryMb:2048,properties:{motd:'base','max-players':'16'}});
 const real=globalThis.fetch;let writes=0;
 vi.spyOn(globalThis,'fetch').mockImplementation((i,o)=>String(i).includes('/files/write') && ++writes>1?Promise.resolve(new Response(null,{status:503})):real(i,o));
 wings.failing.add('/sync');expect((await publish(h.serverId,d)).statusCode).toBe(502);
 expect(writes).toBe(2);wings.failing.clear();vi.restoreAllMocks();
 const {baseRevision,version,needs,reasons}=(await h.api('GET','/revisions/1/diff')).json();
 const r=await h.api('POST','/revisions/1/restore',{baseRevision,version});
 console.log('PROVA após dupla falha',needs,'avisos',reasons.length,'HTTP',r.statusCode,'efeito',r.json().applied,'reinícios',wings.calls.filter(c=>c.includes('restart')).length);
 expect(r.statusCode).toBe(201);expect(wings.disk.get('server.properties')).toBe('motd=base\n');
 if(r.json().applied==='restarted')expect(needs).toBe('restart');
});
