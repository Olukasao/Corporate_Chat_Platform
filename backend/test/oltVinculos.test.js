import test from "node:test";
import assert from "node:assert/strict";
const { cadastroPendente, montarPendentes } = await import("../src/services/oltVinculosService.js");
const o = (serie, apelido, contrato = "", status = "Online") => ({ serie, apelido, contrato, status, olt: "OLT-1", slot: "1", pon: "2" });
const EQ = [o("A", "CTO#FCO_LAGO_AZUL_AV_TONICO_LENCI_2270_CTO05_P2_MARIA_JOSE_SOUZA"), o("B", "CTO#FCO_CENTRO_R_IPE_10_CTO01_P1_ANA_LIMA"), o("C", "CTO#FCO_CENTRO_R_IPE_12_CTO01_P2_ANA_LIMA"), o("D", "X_PEDRO_REIS", "77"), o("E", "CTO_FCO_R_LUA_3_CTO02_P1_RUI_DIAS")];

test("nome com endereço ou nome único é certeza alta; já ligado não entra", () => {
    const l = montarPendentes({ equipamentos: EQ, chamados: [{ contrato: "1", nome: "Maria José de Souza", endereco: "Av. Tonico Lenci, 2270" }, { contrato: "77", nome: "Pedro Reis" }], clientes: [{ contrato: "2", nome: "Rui Dias" }, { contrato: "3", nome: "Zé Ninguém" }] });
    assert.deepEqual(l.map((x) => [x.contrato, x.certeza, x.onu?.serie ?? null, x.chamado]), [["1", "alta", "A", true], ["2", "alta", "E", false], ["3", "nenhuma", null, false]]);
});
test("endereço que não bate: conferir, mesmo com um nome só", () => {
    assert.equal(montarPendentes({ equipamentos: EQ, chamados: [{ contrato: "2", nome: "Rui Dias", endereco: "Avenida Sol, 900" }] })[0].certeza, "conferir");
});
test("duas ONUs iguais ou dois contratos na mesma ONU: conferir", () => {
    assert.equal(montarPendentes({ equipamentos: EQ, chamados: [{ contrato: "1", nome: "Ana Lima", endereco: "Rua Ipê, 99" }] })[0].certeza, "conferir");
    assert.equal(montarPendentes({ equipamentos: EQ, chamados: [{ contrato: "1", nome: "Ana Lima", endereco: "Rua Ipê, 12" }] })[0].onu.serie, "C");
    const dois = montarPendentes({ equipamentos: EQ, chamados: ["1", "2"].map((contrato) => ({ contrato, nome: "Maria José Souza", endereco: "Av Tonico Lenci, 2270" })) });
    assert.ok(dois.every((x) => x.certeza === "conferir" && x.repetida));
});
test("base: só quem tem fatura a vencer; relê o SGP só depois de um dia", async () => {
    let lidas = 0;
    const dados = { geradoEm: new Date().toISOString(), clientes: [{ contrato: "2", nome: "Rui Dias", comFaturaAVencer: true }, { contrato: "9", nome: "Cancelado Antigo", comFaturaAVencer: false }] };
    const base = { configurado: () => true, espiar: () => ({ dados, atualizando: null, erro: null }), consultar: () => { lidas += 1; return { dados, atualizando: { lidas: 0, total: 0 }, erro: null }; } };
    const listar = async () => ({ lidoEm: "x", equipamentos: EQ });
    const r = await cadastroPendente([], { listar, base });
    assert.deepEqual(r.pendentes.map((p) => p.contrato), ["2"]); assert.equal(lidas, 0);
    assert.deepEqual(r.porOlt, [{ olt: "OLT-1", total: 5, semContrato: 4 }]);
    await cadastroPendente([], { listar, base, agora: Date.now() + 25 * 3600_000 }); assert.equal(lidas, 1);
});
