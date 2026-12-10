// Teste de integração do Calendário colaborativo (Workscape Pulse). Precisa de um MariaDB descartável:
//   CALENDARIO_TEST_DB=127.0.0.1:3307 node --test test/calendario.integration.test.js   (cria e apaga o banco calendario_test)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const alvo = process.env.CALENDARIO_TEST_DB;
const pular = !alvo;
if (!pular) {
    const [host, port] = alvo.split(":");
    Object.assign(process.env, { DB_HOST: host, DB_PORT: port, DB_USER: "root", DB_PASSWORD: "", DB_NAME: "calendario_test", JWT_SECRET: "y".repeat(40) });
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let server, base, db, jwt, ioServer, ANEXOS_ROOT;
const tokens = {};
const emitidos = [];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const ligar = (v) => { process.env.WORKSCAPE_PULSE_CALENDAR_ENABLED = v ? "true" : "false"; };

const chamar = async (quem, metodo, caminho, corpo) => {
    const r = await fetch(`${base}/api/calendario-colaborativo${caminho}`, {
        method: metodo,
        headers: { "content-type": "application/json", ...(quem ? { authorization: `Bearer ${tokens[quem]}` } : {}) },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const tipo = r.headers.get("content-type") || "";
    return { status: r.status, body: tipo.includes("json") ? await r.json() : await r.text() };
};

before(async () => {
    if (pular) return;
    const mysql = (await import("mysql2/promise")).default;
    const [host, port] = alvo.split(":");
    const c = await mysql.createConnection({ host, port: Number(port), user: "root", multipleStatements: true });
    await c.query("DROP DATABASE IF EXISTS calendario_test");
    await c.query("CREATE DATABASE calendario_test CHARACTER SET utf8mb4");
    await c.query("USE calendario_test");
    await c.query("CREATE TABLE setores (id INT PRIMARY KEY, nome VARCHAR(50), empresa_id INT)");
    await c.query("CREATE TABLE usuarios (id INT PRIMARY KEY, nome VARCHAR(100), email VARCHAR(100), avatar VARCHAR(200), empresa_id INT, setor_id INT, perfil VARCHAR(30) DEFAULT 'usuario', deletado_em TIMESTAMP NULL)");
    await c.query("INSERT INTO setores VALUES (1,'NOC',1),(2,'Coordenação',1),(3,'NOC',2)");
    await c.query(`INSERT INTO usuarios (id,nome,email,empresa_id,setor_id,perfil) VALUES
        (1,'Lucas','a@x',1,1,'admin'),(2,'Maria Souza','m@x',1,1,'usuario'),(3,'Outra Empresa','o@x',2,3,'usuario'),
        (4,'Coord','c@x',1,2,'usuario'),(5,'Pedro','p@x',1,1,'usuario')`);
    const sql = fs.readFileSync(path.join(__dirname, "../migrations/20261210_create_calendario_colaborativo.sql"), "utf8");
    await c.query(sql);
    await c.query(fs.readFileSync(path.join(__dirname, "../migrations/20261210b_calendario_editado_por.sql"), "utf8"));
    await c.end();

    db = (await import("../src/db/db.js")).default;
    jwt = (await import("jsonwebtoken")).default;
    const express = (await import("express")).default;
    const { Server } = await import("socket.io");
    const mod = await import("../src/Routes/calendarioRoutes.js");
    ANEXOS_ROOT = mod.CALENDARIO_ANEXOS_ROOT;
    const app = express();
    app.use(express.json());
    app.use("/api/calendario-colaborativo", mod.default);
    server = http.createServer(app);
    ioServer = new Server(server);
    // registra o que seria enviado em tempo real
    const toOriginal = ioServer.to.bind(ioServer);
    app.set("io", { to: (sala) => ({ emit: (ev, dados) => { emitidos.push({ sala, ev, dados }); toOriginal(sala).emit(ev, dados); } }) });
    ioServer.use(async (socket, next) => {
        try {
            const { id } = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET);
            const [r] = await db.query("SELECT id, nome, empresa_id FROM usuarios WHERE id = ?", [id]);
            socket.data.user = r[0];
            next();
        } catch { next(new Error("sem login")); }
    });
    ioServer.on("connection", (s) => mod.registrarSocketCalendario(ioServer, s));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    for (const [nome, id] of [["lucas", 1], ["maria", 2], ["outra", 3], ["coord", 4], ["pedro", 5]]) tokens[nome] = jwt.sign({ id }, process.env.JWT_SECRET);
});
after(async () => {
    if (pular) return;
    ioServer.close();
    server.close();
    await db.query("DROP DATABASE calendario_test");
    await db.end();
});

const opts = { skip: pular && "defina CALENDARIO_TEST_DB" };
let nota;

test("chave desligada: tudo 404, nem com login", opts, async () => {
    ligar(false);
    assert.equal((await chamar("lucas", "GET", "/status")).status, 404);
    assert.equal((await chamar("lucas", "POST", "/notas", { data: "2026-12-10", conteudo: "x" })).status, 404);
    assert.equal((await chamar(null, "GET", "/mes?mes=2026-12")).status, 404);
    const [[q]] = await db.query("SELECT COUNT(*) AS n FROM calendario_notas");
    assert.equal(q.n, 0);
});

test("chave ligada: exige login e informa quem modera", opts, async () => {
    ligar(true);
    assert.equal((await chamar(null, "GET", "/status")).status, 401);
    assert.equal((await chamar("maria", "GET", "/status")).body.podeModerar, false);
    assert.equal((await chamar("coord", "GET", "/status")).body.podeModerar, true);
});

test("criar: valida, guarda autor/setor, checklist e menção avisa só a mesma empresa", opts, async () => {
    assert.equal((await chamar("maria", "POST", "/notas", { data: "2026-02-30", conteudo: "x" })).status, 400);
    assert.equal((await chamar("maria", "POST", "/notas", { data: "2026-12-10", conteudo: "   " })).status, 400);
    assert.equal((await chamar("maria", "POST", "/notas", { data: "2026-12-10", conteudo: "x", prioridade: "max" })).status, 400);
    assert.equal((await chamar("maria", "POST", "/notas", { data: "2026-12-10", conteudo: "x", os: "abc" })).status, 400);
    emitidos.length = 0;
    const r = await chamar("maria", "POST", "/notas", {
        data: "2026-12-10", prioridade: "urgente", os: "#4521",
        conteudo: "**Fibra rompida** no Centro <script>alert(1)</script>\n[ ] trocar ONU\n[x] avisar @[Lucas](u:1) e @[Outra Empresa](u:3)",
    });
    assert.equal(r.status, 201);
    nota = r.body;
    assert.equal(nota.autor.nome, "Maria Souza");
    assert.equal(nota.autor.setor, "NOC");
    assert.equal(nota.os, "4521");
    assert.equal(nota.checklistTotal, 2);
    assert.deepEqual(nota.checks, [1]);
    assert.match(nota.conteudo, /<script>/); // guardado como texto; o app não interpreta HTML
    assert.equal(nota.podeEditar, true);
    assert.ok(emitidos.some((e) => e.sala === "empresa_1" && e.ev === "calendario:mudou" && e.dados.data === "2026-12-10"));
    await new Promise((r) => setTimeout(r, 150)); // o aviso de menção sai depois da resposta
    assert.ok(emitidos.some((e) => e.sala === "user_1" && e.ev === "calendario:mencao"));
    assert.ok(!emitidos.some((e) => e.sala === "user_3"));
    assert.ok(!emitidos.some((e) => JSON.stringify(e.dados).includes("Fibra")), "tempo real não leva conteúdo");
});

test("contadores do mês e dia sob demanda", opts, async () => {
    const m = await chamar("pedro", "GET", "/mes?mes=2026-12");
    assert.deepEqual(m.body.dias["2026-12-10"], { total: 1, urgentes: 1, importantes: 0, fixadas: 0, pendentes: 1 });
    const d = await chamar("pedro", "GET", "/dia/2026-12-10");
    assert.equal(d.body.notas.length, 1);
    assert.equal(d.body.notas[0].podeEditar, false);
    assert.equal(d.body.notas[0].podeExcluir, false);
    assert.equal((await chamar("lucas", "GET", "/dia/2026-12-10")).body.notas[0].podeExcluir, true);
});

test("outra empresa não vê nem mexe (404)", opts, async () => {
    assert.equal((await chamar("outra", "GET", "/dia/2026-12-10")).body.notas.length, 0);
    assert.equal((await chamar("outra", "GET", `/notas/${nota.id}`)).status, 404);
    assert.equal((await chamar("outra", "PUT", `/notas/${nota.id}`, { versao: 1, conteudo: "x" })).status, 404);
    assert.equal((await chamar("outra", "DELETE", `/notas/${nota.id}`)).status, 404);
    assert.equal((await chamar("outra", "POST", `/notas/${nota.id}/comentarios`, { texto: "x" })).status, 404);
    assert.equal((await chamar("outra", "POST", `/notas/${nota.id}/ciencia`)).status, 404);
    assert.equal((await chamar("outra", "GET", "/buscar?q=Fibra")).body.notas.length, 0);
});

test("só o autor edita; versão velha dá 409; histórico guarda a anterior", opts, async () => {
    assert.equal((await chamar("pedro", "PUT", `/notas/${nota.id}`, { versao: 1, conteudo: "invadido" })).status, 403);
    assert.equal((await chamar("lucas", "PUT", `/notas/${nota.id}`, { versao: 1, conteudo: "admin não edita texto alheio" })).status, 403);
    const ok = await chamar("maria", "PUT", `/notas/${nota.id}`, { versao: 1, conteudo: "Fibra rompida no Centro\n[ ] trocar ONU", prioridade: "importante" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.versao, 2);
    assert.equal(ok.body.editada, true);
    assert.equal(ok.body.editadaPor.nome, "Maria Souza");
    assert.ok(ok.body.editadaEm);
    assert.equal(ok.body.checklistTotal, 1);
    assert.deepEqual(ok.body.checks, []); // item 1 deixou de existir
    const velho = await chamar("maria", "PUT", `/notas/${nota.id}`, { versao: 1, conteudo: "outra aba" });
    assert.equal(velho.status, 409);
    assert.equal(velho.body.atual.versao, 2);
    const h = await chamar("pedro", "GET", `/notas/${nota.id}/historico`);
    assert.equal(h.body.versoes.length, 1);
    assert.equal(h.body.versoes[0].versao, 1);
    assert.match(h.body.versoes[0].conteudo, /Fibra rompida/);
});

test("checklist e ciência: qualquer colega; comentários com exclusão moderada", opts, async () => {
    assert.deepEqual((await chamar("pedro", "POST", `/notas/${nota.id}/checks/0`)).body.checks, [0]);
    assert.equal((await chamar("pedro", "POST", `/notas/${nota.id}/checks/5`)).status, 400);
    assert.equal((await chamar("pedro", "GET", "/mes?mes=2026-12")).body.dias["2026-12-10"].pendentes, 0);
    const c1 = await chamar("pedro", "POST", `/notas/${nota.id}/ciencia`);
    assert.equal(c1.body.euCiente, true);
    assert.deepEqual(c1.body.ciencias.map((x) => x.nome), ["Pedro"]);
    assert.equal((await chamar("pedro", "POST", `/notas/${nota.id}/ciencia`)).body.euCiente, false);
    const com = await chamar("pedro", "POST", `/notas/${nota.id}/comentarios`, { texto: "Já estou indo" });
    assert.equal(com.status, 201);
    assert.equal((await chamar("maria", "DELETE", `/comentarios/${com.body.id}`)).status, 403);
    const lista = (await chamar("maria", "GET", `/notas/${nota.id}/comentarios`)).body.comentarios;
    assert.equal(lista[0].autor.nome, "Pedro");
    assert.equal(lista[0].podeExcluir, false);
    assert.equal((await chamar("coord", "DELETE", `/comentarios/${com.body.id}`)).status, 200);
    assert.equal((await chamar("maria", "GET", `/notas/${nota.id}`)).body.comentarios, 0);
    const apagado = (await chamar("maria", "GET", `/notas/${nota.id}/comentarios`)).body.comentarios[0];
    assert.equal(apagado.excluido, true);
    assert.equal(apagado.excluidoPor.nome, "Coord");
    assert.equal(apagado.texto, "");
});

test("fixar, copiar, mover para o dia seguinte e repetir", opts, async () => {
    assert.equal((await chamar("pedro", "POST", `/notas/${nota.id}/fixar`)).status, 403);
    assert.equal((await chamar("coord", "POST", `/notas/${nota.id}/fixar`)).body.fixada, true);
    const cp = await chamar("pedro", "POST", `/notas/${nota.id}/copiar`, { data: "2026-12-15" });
    assert.equal(cp.status, 201);
    assert.equal(cp.body.autor.nome, "Pedro");
    assert.equal(cp.body.data, "2026-12-15");
    assert.equal((await chamar("maria", "POST", `/notas/${cp.body.id}/mover`, {})).status, 403);
    const mv = await chamar("pedro", "POST", `/notas/${cp.body.id}/mover`, {});
    assert.equal(mv.body.data, "2026-12-16");
    const rep = await chamar("maria", "POST", "/notas", { data: "2026-12-20", conteudo: "Plantão de fim de semana", repetir: "semanal", vezes: 3 });
    assert.equal(rep.status, 201);
    const [r] = await db.query("SELECT DATE_FORMAT(data_operacional,'%Y-%m-%d') d FROM calendario_notas WHERE serie_id = ? ORDER BY d", [rep.body.id]);
    assert.deepEqual(r.map((x) => x.d), ["2026-12-20", "2026-12-27", "2027-01-03"]);
});

test("busca por texto, OS, autor, prioridade, pendências e período; LIKE escapado", opts, async () => {
    assert.equal((await chamar("pedro", "GET", "/buscar?q=fibra")).body.notas.length, 2);
    assert.equal((await chamar("pedro", "GET", "/buscar?q=4521")).body.notas.length, 2);
    assert.equal((await chamar("pedro", "GET", "/buscar?os=4521&autor=2")).body.notas.length, 1);
    assert.equal((await chamar("pedro", "GET", "/buscar?prioridade=normal")).body.notas.length, 3);
    assert.equal((await chamar("pedro", "GET", "/buscar?q=Maria")).body.notas.length, 4);
    assert.equal((await chamar("pedro", "GET", "/buscar?de=2026-12-21&ate=2026-12-31")).body.notas.length, 1);
    assert.equal((await chamar("pedro", "GET", "/buscar?q=%25")).body.notas.length, 0);
    assert.equal((await chamar("pedro", "GET", "/buscar?pendentes=1")).body.notas.length, 1); // a cópia tem item aberto
    assert.equal((await chamar("pedro", "GET", "/buscar?autor=abc")).status, 400);
});

test("rascunho é de cada um e some ao publicar", opts, async () => {
    await chamar("pedro", "PUT", "/rascunho/2026-12-11", { conteudo: "começando..." });
    assert.equal((await chamar("pedro", "GET", "/rascunho/2026-12-11")).body.rascunho.conteudo, "começando...");
    assert.equal((await chamar("maria", "GET", "/rascunho/2026-12-11")).body.rascunho, null);
    await chamar("pedro", "POST", "/notas", { data: "2026-12-11", conteudo: "pronto" });
    assert.equal((await chamar("pedro", "GET", "/rascunho/2026-12-11")).body.rascunho, null);
});

test("anexo: só o autor envia, formato verificado, link assinado e que vence", opts, async () => {
    const enviar = async (quem, nome, bytes) => {
        const fd = new FormData();
        fd.set("arquivo", new Blob([bytes]), nome);
        const r = await fetch(`${base}/api/calendario-colaborativo/notas/${nota.id}/anexos`, { method: "POST", headers: { authorization: `Bearer ${tokens[quem]}` }, body: fd });
        return { status: r.status, body: await r.json() };
    };
    assert.equal((await enviar("pedro", "a.png", PNG)).status, 403);
    assert.equal((await enviar("maria", "a.png", Buffer.from("<?php"))).status, 400);
    assert.equal((await enviar("maria", "a.html", Buffer.from("<html>"))).status, 400);
    const ok = await enviar("maria", "foto poste.png", PNG);
    assert.equal(ok.status, 201);
    const a = ok.body.nota.anexos[0];
    assert.equal(a.nome, "foto poste.png");
    const arq = await fetch(base + a.url);
    assert.equal(arq.status, 200);
    assert.equal(arq.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await arq.arrayBuffer()), PNG);
    assert.equal((await fetch(base + a.url.replace(/t=./, "t=Z"))).status, 403);
    assert.equal((await fetch(base + a.url.replace(/e=\d+/, "e=1"))).status, 403);
    assert.equal((await fetch(base + a.url.replace(`/anexos/${a.id}/`, `/anexos/${a.id + 1}/`))).status, 403);
    assert.equal((await chamar("pedro", "DELETE", `/anexos/${a.id}`)).status, 403);
    assert.equal((await chamar("maria", "DELETE", `/anexos/${a.id}`)).status, 200);
    fs.rmSync(ANEXOS_ROOT, { recursive: true, force: true });
});

test("excluir: comum não apaga de outro; autor apaga; coordenação modera com auditoria", opts, async () => {
    assert.equal((await chamar("pedro", "DELETE", `/notas/${nota.id}`)).status, 403);
    const outra = (await chamar("pedro", "POST", "/notas", { data: "2026-12-10", conteudo: "minha" })).body;
    assert.equal((await chamar("pedro", "DELETE", `/notas/${outra.id}`)).status, 200);
    assert.equal((await chamar("coord", "DELETE", `/notas/${nota.id}`)).status, 200);
    assert.equal((await chamar("maria", "GET", `/notas/${nota.id}`)).status, 404);
    // no dia, no lugar da anotação fica "apagada por ... às ...", sem o texto
    const dia = (await chamar("pedro", "GET", "/dia/2026-12-10")).body.notas;
    const lapide = dia.find((x) => x.id === nota.id);
    assert.equal(lapide.excluida, true);
    assert.equal(lapide.excluidaPor.nome, "Coord");
    assert.equal(lapide.conteudo, undefined);
    assert.equal(dia.find((x) => x.id === outra.id).excluidaPor.nome, "Pedro");
    assert.equal(dia.at(-1).excluida, true); // apagadas vão para o fim
    assert.equal((await chamar("pedro", "GET", "/mes?mes=2026-12")).body.dias["2026-12-10"], undefined);
    const [[soft]] = await db.query("SELECT excluido_por FROM calendario_notas WHERE id = ?", [nota.id]);
    assert.equal(soft.excluido_por, 4); // exclusão lógica: a linha continua no banco
    await new Promise((r) => setTimeout(r, 200));
    const [aud] = await db.query("SELECT acao FROM audit_logs WHERE entidade = 'calendario_nota' AND entidade_id = ?", [String(nota.id)]);
    assert.ok(aud.some((x) => x.acao === "CALENDARIO_NOTA_MODERADA"));
});

test("tempo real: quem está no dia, digitando, e nada com a chave desligada", opts, async () => {
    const { io } = await import("socket.io-client");
    const conectar = (quem) => new Promise((ok, erro) => {
        const s = io(base, { auth: { token: tokens[quem] }, transports: ["websocket"], reconnection: false });
        s.on("connect", () => ok(s));
        s.on("connect_error", erro);
    });
    const esperar = (s, ev, filtro = () => true, ms = 2000) => new Promise((ok, erro) => {
        const t = setTimeout(() => erro(new Error(`sem ${ev}`)), ms);
        const f = (d) => { if (filtro(d)) { clearTimeout(t); s.off(ev, f); ok(d); } };
        s.on(ev, f);
    });
    const a = await conectar("maria");
    const b = await conectar("pedro");
    const c = await conectar("outra");
    try {
        const p1 = esperar(a, "calendario:presentes", (d) => d.pessoas.length === 2);
        a.emit("calendario:entrar", { data: "2026-12-10" });
        await new Promise((r) => setTimeout(r, 100));
        b.emit("calendario:entrar", { data: "2026-12-10" });
        assert.deepEqual((await p1).pessoas.map((p) => p.nome).sort(), ["Maria Souza", "Pedro"]);
        // outra empresa no "mesmo dia" fica em outra sala
        c.emit("calendario:entrar", { data: "2026-12-10" });
        const dig = esperar(a, "calendario:digitando");
        b.emit("calendario:digitando", {});
        assert.equal((await dig).usuario.nome, "Pedro");
        const sozinha = esperar(a, "calendario:presentes", (d) => d.pessoas.length === 1);
        b.disconnect();
        await sozinha;
        ligar(false);
        await assert.rejects(esperar(a, "calendario:digitando", () => true, 400));
        c.emit("calendario:digitando", {});
        const ninguem = esperar(a, "calendario:presentes", () => true, 400);
        const d = await conectar("lucas");
        d.emit("calendario:entrar", { data: "2026-12-10" });
        await assert.rejects(ninguem);
        d.disconnect();
    } finally { a.disconnect(); b.disconnect(); c.disconnect(); ligar(true); }
});
