import test from "node:test";
import assert from "node:assert/strict";
process.env.OLTCLOUD_BASE_URL = "https://olt.example.test";
process.env.OLTCLOUD_TOKEN = "token-fixo";
const { montarAvisoQueda } = await import("../src/services/quedaClienteService.js");
const { processarAfetados, quedasDoContrato, _reiniciarQuedasMassa } = await import("../src/services/oltQuedaMassaService.js");
const { criarRotasClienteLigacao } = await import("../src/Routes/clienteLigacaoRoutes.js");

const onu = (status) => [{ status, olt: "GPON-OLT-DAS-001", slot: "6", pon: "6" }];
const q = { nome: "Centro", inicio: "2026-12-29T16:10:00.000Z", afetados: 18, leitura: "fibra" };
const incidente = { tipo: "pon_loss", olt: "GPON-OLT-DAS-001", slotPon: "6/6", inicio: "2026-12-29 13:10:00", dispositivosAtivos: 18 };

test("cliente fora junto com a área", () => {
    assert.deepEqual(montarAvisoQueda({ equipamentos: onu("LOSS"), membro: q }), { cliente: "fora", local: "Centro", desde: q.inicio, clientes: 18, causa: "fibra" });
    // Sem resposta da OLT Cloud, o detector ainda vale.
    assert.equal(montarAvisoQueda({ equipamentos: null, membro: q }).cliente, "fora");
});
test("PON fora: horário da OLT Cloud é de Brasília; ONU online não conta como atingida", () => {
    const a = montarAvisoQueda({ equipamentos: onu("LOSS"), incidentes: [incidente] });
    assert.equal(a.cliente, "fora");
    assert.equal(a.desde, "2026-12-29T16:10:00.000Z");
    assert.equal(montarAvisoQueda({ equipamentos: onu("Online"), incidentes: [incidente] }).cliente, "online");
    assert.equal(montarAvisoQueda({ equipamentos: onu("LOSS"), incidentes: [{ ...incidente, slotPon: "6/7" }] }), null);
    assert.equal(montarAvisoQueda({ equipamentos: onu("LOSS"), pons: [{ tipo: "fora", olt: "GPON-OLT-DAS-001", slot: "6", pon: "6", desde: "x", clientes: 9 }] }).clientes, 9);
    assert.equal(montarAvisoQueda({ equipamentos: onu("LOSS"), pons: [{ tipo: "erros", olt: "GPON-OLT-DAS-001", slot: "6", pon: "6" }] }), null);
});
test("queda no bairro sem o cliente na lista não afirma que ele foi atingido", () => {
    assert.equal(montarAvisoQueda({ equipamentos: [], area: q }).cliente, "desconhecido");
    assert.equal(montarAvisoQueda({ equipamentos: onu("LOSS"), area: q }).cliente, "desconhecido");
    assert.equal(montarAvisoQueda({ equipamentos: onu("Online"), area: q }).cliente, "online");
    assert.equal(montarAvisoQueda({ equipamentos: onu("LOSS") }), null);
});
test("sem quedas abertas, quedasDoContrato não acha nada", () => {
    _reiniciarQuedasMassa();
    processarAfetados([], { enviarSite: false });
    assert.deepEqual(quedasDoContrato("100", "Centro"), { membro: null, area: null });
});
test("rota limpa o contrato e devolve o aviso", async () => {
    const chamadas = [];
    const r = criarRotasClienteLigacao({ auth: (_q, _s, n) => n(), servico: {}, diagnostico: {}, risco: {}, avisoQueda: async (...a) => { chamadas.push(a); return null; } });
    const express = (await import("express")).default, app = express().use(r);
    const s = app.listen(0, "127.0.0.1"); await new Promise((ok) => s.once("listening", ok));
    try {
        const resp = await fetch(`http://127.0.0.1:${s.address().port}/queda/contrato/35542x?bairro=Centro`);
        assert.deepEqual(await resp.json(), { aviso: null });
        assert.deepEqual(chamadas, [["35542", "Centro"]]);
    } finally { s.close(); }
});
