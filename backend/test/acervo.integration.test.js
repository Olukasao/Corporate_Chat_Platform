// Teste de integração do Acervo. Precisa de um MariaDB descartável:
//   ACERVO_TEST_DB=127.0.0.1:3307 node --test test/acervo.integration.test.js   (cria e apaga o banco acervo_test)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const alvo = process.env.ACERVO_TEST_DB;
const pular = !alvo;
if (!pular) {
  const [host, port] = alvo.split(":");
  Object.assign(process.env, { DB_HOST: host, DB_PORT: port, DB_USER: "root", DB_PASSWORD: "", DB_NAME: "acervo_test", JWT_SECRET: "x".repeat(40) });
}

let server, base, db, jwt, express, ACERVO_ROOT;
const tokens = {};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const chamar = async (quem, metodo, caminho, corpo) => {
  const r = await fetch(`${base}/api/acervo${caminho}`, {
    method: metodo, headers: { "content-type": "application/json", ...(quem ? { authorization: `Bearer ${tokens[quem]}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const tipo = r.headers.get("content-type") || "";
  return { status: r.status, body: tipo.includes("json") ? await r.json() : await r.text() };
};
const enviar = async (quem, nome, bytes, extra = {}) => {
  const fd = new FormData();
  fd.set("arquivo", new Blob([bytes]), nome);
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  const r = await fetch(`${base}/api/acervo/posts`, { method: "POST", headers: { authorization: `Bearer ${tokens[quem]}` }, body: fd });
  return { status: r.status, body: await r.json() };
};

before(async () => {
  if (pular) return;
  const mysql = (await import("mysql2/promise")).default;
  const [host, port] = alvo.split(":");
  const c = await mysql.createConnection({ host, port: Number(port), user: "root" });
  await c.query("DROP DATABASE IF EXISTS acervo_test");
  await c.query("CREATE DATABASE acervo_test CHARACTER SET utf8mb4");
  await c.end();
  db = (await import("../src/db/db.js")).default;
  jwt = (await import("jsonwebtoken")).default;
  express = (await import("express")).default;
  await db.query("CREATE TABLE empresas (id INT PRIMARY KEY, nome VARCHAR(50))");
  await db.query("CREATE TABLE setores (id INT PRIMARY KEY, nome VARCHAR(50), empresa_id INT)");
  await db.query("CREATE TABLE usuarios (id INT PRIMARY KEY, nome VARCHAR(100), email VARCHAR(100), empresa_id INT, setor_id INT, perfil VARCHAR(30) DEFAULT 'usuario', deletado_em TIMESTAMP NULL)");
  await db.query("INSERT INTO empresas VALUES (1,'AcessaNet')");
  await db.query("INSERT INTO setores VALUES (1,'NOC',1)");
  await db.query("INSERT INTO usuarios (id,nome,email,empresa_id,setor_id,perfil) VALUES (1,'Lucas Silva Santos','a@x',1,1,'admin'),(2,'Maria Souza','m@x',1,1,'usuario')");
  const mod = await import("../src/Routes/acervoRoutes.js");
  ACERVO_ROOT = mod.ACERVO_ROOT;
  const app = express();
  app.use(express.json());
  app.use("/api/acervo", mod.default);
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [nome, id] of [["lucas", 1], ["maria", 2]]) tokens[nome] = jwt.sign({ id }, process.env.JWT_SECRET);
});
after(async () => {
  if (pular) return;
  server.close();
  await db.query("DROP DATABASE acervo_test");
  await db.end();
});

const opts = { skip: pular && "defina ACERVO_TEST_DB" };
let post;

test("sem login nada; só o designer publica", opts, async () => {
  assert.equal((await chamar(null, "GET", "/posts")).status, 401);
  assert.deepEqual((await chamar("lucas", "GET", "/eu")).body, { podePublicar: true, nome: "Lucas Silva Santos" });
  assert.equal((await chamar("maria", "GET", "/eu")).body.podePublicar, false);
  assert.equal((await enviar("maria", "a.png", PNG)).status, 403);
});

test("publica imagem, rejeita formato falso e executável", opts, async () => {
  assert.equal((await enviar("lucas", "x.png", Buffer.from("<?php echo 1;"))).status, 400);
  assert.equal((await enviar("lucas", "x.exe", PNG)).status, 400);
  assert.equal((await enviar("lucas", "x.svg", Buffer.from("<svg onload=alert(1)>"))).status, 400);
  const r = await enviar("lucas", "arte final.png", PNG, { legenda: "  Banner de dezembro #natal  ", largura: "1", altura: "1" });
  assert.equal(r.status, 201);
  post = r.body;
  assert.equal(post.tipo, "imagem");
  assert.equal(post.legenda, "Banner de dezembro #natal");
  assert.equal(post.autor.nome, "Lucas Silva Santos");
  assert.equal(post.nomeOriginal, "arte final.png");
});

test("lista com link assinado que serve o arquivo; adulterar o link falha", opts, async () => {
  const l = (await chamar("maria", "GET", "/posts")).body.itens;
  assert.equal(l.length, 1);
  assert.equal(l[0].podeEditar, false);
  const ok = await fetch(base + l[0].url);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/png");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), PNG);
  const baixar = await fetch(base + l[0].urlDownload);
  assert.match(baixar.headers.get("content-disposition"), /^attachment/);
  assert.equal((await fetch(base + l[0].url.replace(/t=./, "t=Z"))).status, 403);
  assert.equal((await fetch(base + l[0].url.replace(/e=\d+/, "e=1"))).status, 403);
});

test("curtir alterna; legenda e fixar só do dono; excluir apaga o arquivo", opts, async () => {
  assert.deepEqual((await chamar("maria", "POST", `/posts/${post.id}/curtir`)).body, { curtiu: true, curtidas: 1 });
  assert.deepEqual((await chamar("maria", "POST", `/posts/${post.id}/curtir`)).body, { curtiu: false, curtidas: 0 });
  assert.equal((await chamar("maria", "PATCH", `/posts/${post.id}`, { legenda: "x" })).status, 403);
  assert.equal((await chamar("maria", "DELETE", `/posts/${post.id}`)).status, 403);
  const e = await chamar("lucas", "PATCH", `/posts/${post.id}`, { legenda: "Nova legenda", fixado: true });
  assert.equal(e.body.legenda, "Nova legenda");
  assert.equal(e.body.fixado, true);
  const [[linha]] = await db.query("SELECT caminho FROM acervo_posts WHERE id = ?", [post.id]);
  const arquivo = path.join(ACERVO_ROOT, linha.caminho);
  assert.ok(fs.existsSync(arquivo));
  assert.equal((await chamar("lucas", "DELETE", `/posts/${post.id}`)).status, 200);
  assert.ok(!fs.existsSync(arquivo));
  assert.equal((await chamar("maria", "GET", "/posts")).body.itens.length, 0);
});

test("pastas: só o designer organiza; publicar e mover; apagar devolve à raiz", opts, async () => {
  assert.equal((await chamar("maria", "POST", "/pastas", { nome: "Natal" })).status, 403);
  assert.equal((await chamar("lucas", "POST", "/pastas", { nome: "   " })).status, 400);
  const nat = await chamar("lucas", "POST", "/pastas", { nome: "  Natal   2026 " });
  assert.equal(nat.status, 201);
  assert.equal(nat.body.nome, "Natal 2026");
  assert.equal((await chamar("lucas", "POST", "/pastas", { nome: "Natal 2026" })).status, 409);
  const redes = (await chamar("lucas", "POST", "/pastas", { nome: "Redes" })).body;
  assert.equal((await chamar("lucas", "PATCH", `/pastas/${redes.id}`, { nome: "Natal 2026" })).status, 409);
  assert.equal((await chamar("lucas", "PATCH", `/pastas/${redes.id}`, { nome: "Redes sociais" })).body.nome, "Redes sociais");

  assert.equal((await enviar("lucas", "a.png", PNG, { pastaId: "9999" })).status, 404);
  const a = (await enviar("lucas", "a.png", PNG, { pastaId: String(nat.body.id) })).body;
  const b = (await enviar("lucas", "b.png", PNG)).body;
  assert.equal(a.pastaId, nat.body.id);
  assert.equal(b.pastaId, null);

  let ps = (await chamar("maria", "GET", "/pastas")).body.itens;
  assert.equal(ps.length, 2);
  const n = ps.find((p) => p.id === nat.body.id);
  assert.equal(n.total, 1);
  assert.equal((await fetch(base + n.capa.url)).status, 200);

  assert.equal((await chamar("maria", "PATCH", `/posts/${b.id}`, { pastaId: redes.id })).status, 403);
  assert.equal((await chamar("lucas", "PATCH", `/posts/${b.id}`, { pastaId: 9999 })).status, 404);
  assert.equal((await chamar("lucas", "PATCH", `/posts/${b.id}`, { pastaId: redes.id })).body.pastaId, redes.id);

  assert.equal((await chamar("maria", "DELETE", `/pastas/${nat.body.id}`)).status, 403);
  assert.equal((await chamar("lucas", "DELETE", `/pastas/${nat.body.id}`)).status, 200);
  const itens = (await chamar("maria", "GET", "/posts")).body.itens;
  assert.equal(itens.find((p) => p.id === a.id).pastaId, null);
  ps = (await chamar("maria", "GET", "/pastas")).body.itens;
  assert.deepEqual(ps.map((p) => p.nome), ["Redes sociais"]);
});

test("empresa: marca ao publicar, troca depois, rejeita valor inválido (só acessanet e projecta)", opts, async () => {
  assert.equal((await enviar("lucas", "e.png", PNG, { marca: "kollect" })).status, 400);
  assert.equal((await enviar("lucas", "e.png", PNG, { marca: "xyz" })).status, 400);
  const a = (await enviar("lucas", "e.png", PNG, { marca: "projecta" })).body;
  const b = (await enviar("lucas", "f.png", PNG)).body;
  assert.equal(a.marca, "projecta");
  assert.equal(b.marca, null);
  assert.equal((await chamar("maria", "PATCH", `/posts/${b.id}`, { marca: "acessanet" })).status, 403);
  assert.equal((await chamar("lucas", "PATCH", `/posts/${b.id}`, { marca: "kollect" })).status, 400);
  assert.equal((await chamar("lucas", "PATCH", `/posts/${b.id}`, { marca: "acessanet" })).body.marca, "acessanet");
  assert.equal((await chamar("lucas", "PATCH", `/posts/${a.id}`, { marca: null })).body.marca, null);
  const itens = (await chamar("maria", "GET", "/posts")).body.itens;
  assert.equal(itens.find((p) => p.id === b.id).marca, "acessanet");
});

test("carrossel: várias mídias numa publicação, cada uma com link e zip com todas", opts, async () => {
  const fd = new FormData();
  fd.append("legenda", "kit");
  for (const n of ["a.png", "b.png", "a.png"]) fd.append("arquivo", new Blob([PNG]), n);
  for (const w of [10, 20, 30]) fd.append("largura", String(w));
  const r = await fetch(`${base}/api/acervo/posts`, { method: "POST", headers: { authorization: `Bearer ${tokens.lucas}` }, body: fd });
  assert.equal(r.status, 201);
  const p = await r.json();
  assert.equal(p.midias.length, 3);
  assert.deepEqual(p.midias.map((m) => m.largura), [10, 20, 30]);
  for (const m of p.midias) {
    const x = await fetch(base + m.url);
    assert.equal(x.status, 200);
    assert.deepEqual(Buffer.from(await x.arrayBuffer()), PNG);
    assert.match((await fetch(base + m.urlDownload)).headers.get("content-disposition"), /^attachment/);
  }
  assert.equal((await fetch(base + p.midias[1].url.replace(/t=./, "t=Z"))).status, 403);
  const z = await fetch(base + p.urlZip);
  assert.equal(z.status, 200);
  assert.equal(z.headers.get("content-type"), "application/zip");
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(Buffer.from(await z.arrayBuffer()));
  assert.deepEqual(Object.keys(zip.files).sort(), ["a (2).png", "a.png", "b.png"]);
  const lista = (await chamar("maria", "GET", "/posts")).body.itens.find((i) => i.id === p.id);
  assert.equal(lista.midias.length, 3);
  assert.equal((await chamar("lucas", "DELETE", `/posts/${p.id}`)).status, 200);
  assert.equal((await fetch(base + p.midias[1].url)).status, 404);
});

test("novos: conta só publicações de outras pessoas depois do último visto", opts, async () => {
  const antes = (await chamar("maria", "GET", "/novos?desde=0")).body;
  const p = (await enviar("lucas", "n.png", PNG)).body;
  const dep = (await chamar("maria", "GET", `/novos?desde=${antes.ultimoId}`)).body;
  assert.equal(dep.novos, 1);
  assert.equal(dep.ultimoId, p.id);
  assert.equal((await chamar("lucas", "GET", `/novos?desde=${antes.ultimoId}`)).body.novos, 0); // as próprias não contam
  assert.equal((await chamar("maria", "GET", `/novos?desde=${p.id}`)).body.novos, 0);
  await chamar("lucas", "DELETE", `/posts/${p.id}`);
  assert.equal((await chamar("maria", "GET", `/novos?desde=${antes.ultimoId}`)).body.novos, 0);
  assert.equal((await chamar(null, "GET", "/novos")).status, 401);
});
