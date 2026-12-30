import test from "node:test";
import assert from "node:assert/strict";
import { confirmar, configVigia, criarSistemaSaude, criarVigiaCelular, lerMemoria, paradasDaMaquina, problemasAtuais, servicosPm2, situacaoCopias } from "./sistemaSaudeService.js";

const T = Date.parse("2026-12-30T12:00:00-03:00"), H = 3600_000;
const em = (s) => Date.parse(`2026-12-${s}:00-03:00`);

test("memória: disponível desconta o cache", () => {
    const m = lerMemoria("MemTotal:       1000 kB\nMemFree: 10 kB\nMemAvailable:    600 kB\nSwapTotal: 100 kB\nSwapFree: 75 kB\n");
    assert.deepEqual(m, { total: 1024000, usada: 409600, swapTotal: 102400, swapUsada: 25600 });
});

test("paradas: separa queda de desligamento e mostra a mais nova primeiro", () => {
    const p = paradasDaMaquina([
        { inicio: em("28T15:02"), fim: T },
        { inicio: em("04T10:17"), fim: em("18T08:08") },
        { inicio: em("18T08:11"), fim: em("28T14:00") },
    ], [em("18T08:08")], T);
    assert.deepEqual(p.map((x) => [x.planejada, x.duracaoMs / 60000]), [[false, 62], [true, 3]]);
    assert.equal(paradasDaMaquina([{ inicio: 0, fim: 1 }, { inicio: T - 40 * 24 * H, fim: T }], [], T).length, 0);
});

test("serviços: parado de propósito não é falha, essencial parado é, e segredo não vaza", () => {
    const s = servicosPm2([
        { name: "agenda-tecnicos-instalacao", pm2_env: { status: "stopped", DB_PASSWORD: "segredo" } },
        { name: "chat-interno", pm2_env: { status: "stopped", env: { JWT_SECRET: "segredo" } } },
        { name: "motion-player", pm2_env: { status: "online", pm_uptime: T - H }, monit: { memory: 5 } },
        { name: "db-teste", pm2_env: { status: "errored" } },
    ], T);
    assert.deepEqual(s.map((x) => [x.nome, x.estado]), [["chat-interno", "falha"], ["db-teste", "falha"], ["motion-player", "ok"], ["agenda-tecnicos-instalacao", "parado"]]);
    assert.ok(!JSON.stringify(s).includes("segredo"));
    assert.deepEqual(problemasAtuais({ servicos: s }).map((p) => p.id), ["servico:chat-interno"]);
});

test("cópias: vale a mais nova, arquivo vazio não conta, sem cópia é falha", () => {
    const pastas = { a: [{ nome: "x-1.gz", bytes: 9, em: T - 60 * H }, { nome: "x-2.gz", bytes: 9, em: T - 3 * H }, { nome: "x-3.gz", bytes: 0, em: T }] };
    const c = (id, re) => ({ id, nome: id, atrasoH: 26, falhaH: 50, onde: [["a", re]] });
    const r = situacaoCopias((p) => pastas[p] ?? [], T, [c("ok", /^x/), c("velha", /1/), c("nada", /^y/)]);
    assert.deepEqual(r.map((x) => [x.id, x.estado, x.guardadas]), [["ok", "ok", 2], ["velha", "falha", 1], ["nada", "falha", 0]]);
    assert.match(problemasAtuais({ copias: r })[1].texto, /sem cópia/);
});

test("só vai para o celular o que durou três leituras seguidas", () => {
    const p = [{ id: "disco", texto: "x" }];
    let r = confirmar({}, p); assert.equal(r.confirmados.length, 0);
    r = confirmar(r.contagem, p); r = confirmar(r.contagem, p); assert.equal(r.confirmados.length, 1);
    r = confirmar(r.contagem, []); r = confirmar(r.contagem, p); assert.equal(r.confirmados.length, 0);
});

test("uma leitura que falha não derruba o painel", async () => {
    const s = criarSistemaSaude({ rodar: async () => { throw new Error("x"); }, listar: () => [], zabbix: () => ({ configurado: false, atualizadoEm: null, pops: [] }), agora: () => T });
    const d = await s.verificar();
    assert.ok(d.servidor.memoria.total > 0);
    assert.equal(d.paradas, null);
    assert.ok(d.semLeitura.includes("serviços"));
});

test("sinal ao site: sai mesmo com a coleta quebrada e diz se o celular está ligado", async () => {
    const env = { CONTRATACOES_FEED_URL: "https://site.exemplo/api/integracoes/contratacoes/pendentes", MARKETING_FEED_TOKEN: "t" };
    assert.equal(configVigia(env).url, "https://site.exemplo/api/integracoes/vigia/sinal");
    const pedidos = []; let resposta = { ok: true, celular: false };
    const buscar = async (url, o) => { pedidos.push([url, JSON.parse(o.body)]); return { ok: true, json: async () => resposta }; };
    const v = criarVigiaCelular({ saude: { verificar: async () => { throw new Error("x"); } }, env, buscar, agora: () => T });
    assert.equal(v.situacao().estado, "sem-sinal");
    await v.ciclo();
    assert.deepEqual(pedidos[0][1], { problemas: [] });
    assert.equal(v.situacao().estado, "sem-telegram");
    assert.equal((await v.testar()).enviado, false);
    resposta = { ok: true, celular: true, enviado: true };
    await v.ciclo();
    assert.equal(v.situacao().estado, "ligado");
    assert.deepEqual(await v.testar(), { enviado: true });
});

test("no ambiente de testes nada é enviado", async () => {
    const v = criarVigiaCelular({ saude: {}, ligado: false, buscar: async () => assert.fail("não devia enviar") });
    v.iniciar();
    assert.equal(v.situacao().estado, "teste");
    assert.equal((await v.testar()).enviado, false);
});
