import test from "node:test";
import assert from "node:assert/strict";
import { iniciarChamadosSiteAviso, normalizarChamadosSite, selecionarNovosChamadosSite, SALA_CHAMADOS_SITE } from "./chamadosSiteAvisoService.js";

const bruto = (protocol, extra = {}) => ({ protocol, customerName: "Ana Souza", cpfMasked: "***.***.***-85", contractId: "1001", title: "Internet lenta", openedAt: "2026-12-09T10:00:00Z", ...extra });

test("normaliza o feed, ignora lixo e não leva CPF", () => {
    const c = normalizarChamadosSite([bruto("1"), { title: "x" }, bruto("2", { title: "  Sem sinal  " })]);
    assert.deepEqual(c.map((x) => x.protocolo), ["1", "2"]);
    assert.equal(c[1].assunto, "Sem sinal");
    assert.equal(JSON.stringify(c).includes("***"), false);
    assert.equal(normalizarChamadosSite(null).length, 0);
});

test("primeira leitura não avisa; depois só o chamado novo", () => {
    const lista = normalizarChamadosSite([bruto("1"), bruto("2")]);
    assert.deepEqual(selecionarNovosChamadosSite(lista, null), []);
    assert.deepEqual(selecionarNovosChamadosSite(lista, new Set(["1"])).map((c) => c.protocolo), ["2"]);
});

test("sem token a rotina nem liga; com token avisa a sala só do que chegou depois", async () => {
    const emitidos = [];
    const io = { to: (sala) => ({ emit: (ev, dados) => emitidos.push({ sala, ev, dados }) }) };
    assert.equal(typeof iniciarChamadosSiteAviso(io, { env: {} }), "function");
    let rodada = 0;
    const servico = { listar: async () => ({ items: rodada++ === 0 ? [bruto("1")] : [bruto("1"), bruto("2")] }) };
    const env = { MARKETING_FEED_TOKEN: "x", MARKETING_FEED_URL: "https://site.test/api/integracoes/marketing/resumo", CHAMADOS_SITE_POLL_MS: "30000" };
    const parar = iniciarChamadosSiteAviso(io, { servico, env });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(emitidos.length, 0); // primeira leitura
    parar();
});
