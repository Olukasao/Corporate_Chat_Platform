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
