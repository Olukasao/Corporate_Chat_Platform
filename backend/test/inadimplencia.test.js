import test from "node:test";
import assert from "node:assert/strict";
import { agruparPorContrato, criarServicoInadimplencia, mascararDocumento } from "../src/services/inadimplenciaService.js";

const tit = (contrato, venc, status = "aberto", extra = {}) => ({ id: `${contrato}-${venc}`, clienteContrato: contrato, clienteNome: `Cliente ${contrato}`, clienteCpfcnpj: "12345678909", status, dataVencimento: venc, valor: "99.90", valorCorrigido: "101.50", ...extra });

test("separa em atraso, em atraso com fatura a vencer e só a vencer", () => {
    const r = agruparPorContrato([
        tit(1, "2026-11-10"), tit(1, "2026-12-20"),
        tit(2, "2026-10-01"),
        tit(3, "2026-12-15"),
        tit(4, "2026-11-01", "pago"),
        tit(5, "2026-11-01", "aberto", { dataCancelamento: "2026-11-05" }),
    ], "2026-12-11");
    assert.deepEqual(r.map((c) => c.contrato), ["2", "1", "3"]);
    const [c2, c1, c3] = r;
    assert.equal(c2.diasAtraso, 71);
    assert.equal(c1.emAtraso && c1.comFaturaAVencer, true);
    assert.equal(c1.totalVencido, 101.5);
    assert.equal(c1.totalAVencer, 99.9);
    assert.equal(c3.emAtraso, false);
    assert.equal(c3.proximoVencimento, "2026-12-15");
    assert.equal(c1.documento, "123.***.***-09");
});

test("só aceita link https", () => {
    const [c] = agruparPorContrato([tit(1, "2026-11-10", "aberto", { link_cobranca: "javascript:alert(1)", link: "https://sgp/x" })], "2026-12-11");
    assert.equal(c.faturas[0].link, "https://sgp/x");
});

test("mascara CNPJ", () => assert.equal(mascararDocumento("12.345.678/0001-90"), "12.***.***/****-90"));

test("lê todas as páginas, guarda o resultado e não refaz enquanto está válido", async () => {
    const corpos = [];
    const titulos = Array.from({ length: 600 }, (_, i) => tit(i % 7, i % 2 ? "2026-11-20" : "2026-12-20", i % 3 ? "aberto" : "pago"));
    const fetchImpl = async (_url, init) => {
        const p = new URLSearchParams(init.body);
        corpos.push(p);
        const o = Number(p.get("offset"));
        return { ok: true, json: async () => ({ titulos: titulos.slice(o, o + 250), paginacao: { total: titulos.length } }) };
    };
    const agora = new Date("2026-12-11T15:00:00Z");
    const s = criarServicoInadimplencia({ fetchImpl, agora: () => agora, config: () => ({ baseUrl: "https://sgp", username: "u", password: "p", diasAtras: 120, diasFrente: 30, validadeMs: 60000, paralelo: 2, timeoutMs: 5000 }) });
    const a = s.consultar();
    assert.equal(a.dados, null);
    assert.ok(a.atualizando);
    await s.atualizar();
    const b = s.consultar();
    assert.equal(b.atualizando, null);
    assert.equal(b.dados.faturasLidas, 600);
    assert.equal(corpos.length, 3);
    assert.equal(corpos[0].get("data_vencimento_inicio"), "2026-08-13");
    assert.equal(corpos[0].get("data_vencimento_fim"), "2027-01-10");
    assert.equal(b.dados.totais.emAtraso, 7);
    assert.equal(b.dados.totais.emAtrasoEAVencer, 7);
    assert.equal(corpos.length, 3, "não refaz dentro da validade");
});

test("erro do SGP fica registrado e o resultado anterior continua", async () => {
    let falhar = false;
    const fetchImpl = async () => falhar ? { ok: false, status: 500 } : { ok: true, json: async () => ({ titulos: [tit(1, "2026-11-01")], paginacao: { total: 1 } }) };
    let agora = new Date("2026-12-11T15:00:00Z");
    const s = criarServicoInadimplencia({ fetchImpl, agora: () => agora, config: () => ({ baseUrl: "https://sgp", username: "u", password: "p", diasAtras: 30, diasFrente: 0, validadeMs: 1000, paralelo: 1, timeoutMs: 5000 }) });
    await s.atualizar();
    falhar = true;
    agora = new Date("2026-12-11T16:00:00Z");
    s.consultar();
    await s.atualizar();
    const r = s.consultar({ forcar: false });
    assert.equal(r.dados.totais.emAtraso, 1);
    assert.match(r.erro, /500/);
});
