// Wings de mentira para o e2e: responde só às duas rotas que o painel consulta a cada 10 s.
// A prova com o Wings de verdade fica no PR (evidências). Uso: node e2e/wings-falso.cjs <porta>
const http = require("node:http");

const GB = 1024 ** 3;
const respostas = {
  "/api/system": { version: "1.0.0-e2e" },
  "/api/system/utilization": { memory_total: 16 * GB, disk_total: 200 * GB, disk_used: 40 * GB },
};

http
  .createServer((req, res) => {
    const body = respostas[req.url];
    if (!body || !req.headers.authorization?.startsWith("Bearer ")) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  })
  .listen(Number(process.argv[2]), "127.0.0.1");
