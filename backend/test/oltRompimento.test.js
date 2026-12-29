import test from "node:test";
import assert from "node:assert/strict";
process.env.OLTCLOUD_BASE_URL = "https://olt.example.test";
process.env.OLTCLOUD_TOKEN = "token-fixo";
const { analisarRompimento, caixaDoApelido, localDoApelido } = await import("../src/services/oltRompimentoService.js");
const { manterDistancias } = await import("../src/services/oltInsightsService.js");

const T0 = Date.parse("2026-12-29T12:10:00-03:00"), CAIU = "2026-12-29 12:10:24";
let n = 0;
const onu = (caixa, status, distancia = null, extra = {}) => ({ contrato: String(++n), serie: `S${n}`, status, distancia, ultimaQueda: status === "Online" ? "2026-12-08 11:37:46" : CAIU, apelido: `CTO#FCO_CBT_R_IPE_${caixa}0_CTO0${caixa}_P${n % 16}_FULANO_TAL`, ...extra });
const ler = (l, coords = new Map()) => analisarRompimento(l, coords, T0);
const caixa = (c, status, dist) => [onu(c, status, dist), onu(c, status)];

test("caixa e local saem do apelido, sem o nome do cliente", () => {
    assert.equal(caixaDoApelido("CTO#FCO_CBT_R_NATUREZA_10_CTO02_P7_JOSE"), 2);
    assert.equal(caixaDoApelido("CA_FCO_CBT_R_ARCO_IRIS_18_CTO6_P2_PATRICIA"), 6);
    assert.equal(caixaDoApelido("CTO_FCO_EST_53_CTOSN_P7_ALDA"), null);
    assert.equal(caixaDoApelido(""), null);
    assert.equal(localDoApelido("CTO#FCO_CBT_R_NATUREZA_10_CTO02_P7_JOSE_BASILIO"), "CBT R NATUREZA 10");
});
test("em linha: aponta o trecho entre a última que funciona e a primeira fora", () => {
    const { leitura, caixas } = ler([...caixa(1, "Online", 9000), ...caixa(2, "Online", 9500), ...caixa(3, "LOSS", 10000), ...caixa(4, "LOSS", 11000)]);
    assert.equal(leitura.tipo, "trecho"); assert.deepEqual(leitura.entre, [2, 3]);
    assert.deepEqual(caixas.map((c) => c.estado), ["funcionando", "funcionando", "fora", "fora"]);
});
test("ordem não confirma: ramal, sem afirmar o trecho; falta de medida também", () => {
    assert.equal(ler([...caixa(1, "LOSS", 9000), ...caixa(2, "LOSS", 9100), ...caixa(3, "Online", 9500)]).leitura.tipo, "ramal");
    const sem = ler([...caixa(1, "Online", 9000), ...caixa(2, "LOSS", 9500), ...caixa(3, "LOSS")]).leitura;
    assert.equal(sem.tipo, "ramal"); assert.equal(sem.comecar, 2);
});
test("PON inteira, uma caixa, parcial, energia, um cliente só e sem caixa no cadastro", () => {
    assert.equal(ler([...caixa(1, "LOSS", 9000), ...caixa(2, "LOSS")]).leitura.tipo, "tronco");
    assert.equal(ler([...caixa(1, "LOSS"), ...caixa(2, "Online")]).leitura.tipo, "caixa");
    assert.equal(ler([onu(1, "LOSS"), onu(1, "Online"), ...caixa(2, "Online")]).leitura.tipo, "parcial");
    assert.equal(ler([...caixa(1, "Sem Energia"), ...caixa(2, "Sem Energia")]).leitura.tipo, "energia");
    assert.equal(ler([onu(1, "LOSS"), ...caixa(2, "Online")]).leitura.tipo, "cliente");
    assert.equal(ler([onu(1, "LOSS", null, { apelido: "TESTE" })]).leitura.tipo, "inconclusivo");
    assert.equal(ler(caixa(1, "Online")).leitura.tipo, "sem_queda");
});
test("quem já estava fora antes da queda e ONU desabilitada não contam", () => {
    const r = ler([onu(1, "LOSS", null, { ultimaQueda: "2026-02-13 14:45:51" }), onu(1, "Desabilitada"), ...caixa(1, "Online"), ...caixa(2, "LOSS")]);
    assert.equal(r.jaEstavamFora, 1); assert.equal(r.caixas[0].estado, "funcionando");
});
test("posição é a mediana das casas; coordenada longe da PON fica de fora", () => {
    const l = [...caixa(1, "LOSS"), onu(1, "LOSS"), ...caixa(2, "Online")];
    const c = new Map([[l[0].contrato, [-23.33, -46.77]], [l[1].contrato, [-23.3302, -46.7702]], [l[2].contrato, [-23.26, -46.75]], [l[3].contrato, [-23.331, -46.771]], [l[4].contrato, [null, null]]]);
    const r = ler(l, c);
    assert.equal(r.caixas[0].casas, 2); assert.ok(r.caixas[0].pos[0] < -23.32);
});
test("distância conhecida fica guardada quando a ONU cai, só na mesma PON", () => {
    const e = { serie: "A", olt: "O", slot: "1", pon: "2" };
    assert.equal(manterDistancias([{ ...e, distancia: null }], [{ ...e, distancia: 900 }])[0].distancia, 900);
    assert.equal(manterDistancias([{ ...e, pon: "3", distancia: null }], [{ ...e, distancia: 900 }])[0].distancia, null);
});
