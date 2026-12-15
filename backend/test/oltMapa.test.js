import test from "node:test";
import assert from "node:assert/strict";

process.env.OLTCLOUD_BASE_URL = "https://olt.example.test";
process.env.OLTCLOUD_TOKEN = "token-fixo";

const { contratosParaLer, estadoNoMapa, montarPontos, ESTADOS } = await import("../src/services/oltMapaService.js");

test("contratos para ler: novos primeiro, depois vencidos; sem coordenada vence mais cedo", () => {
    const agora = 1_000_000_000;
    const cache = new Map([
        ["1", [-23.3, -46.7, "Centro", agora - 3600]], // recente
        ["2", [-23.3, -46.7, "Centro", agora - 15 * 86400]], // vencido
        ["3", [null, null, "", agora - 3 * 86400]], // sem coordenada há 3 dias
        ["4", [null, null, "", agora - 3600]], // sem coordenada recente
    ]);
    assert.deepEqual(contratosParaLer(["1", "2", "3", "4", "5"], cache, agora), ["5", "2", "3"]);
});

test("estado no mapa: online pelo sinal, fora do ar separa energia de LOSS", () => {
    assert.equal(estadoNoMapa({ status: "Online", rxOnu: -20, rxOlt: -22 }, -27), "bom");
    assert.equal(estadoNoMapa({ status: "Online", rxOnu: -28, rxOlt: -22 }, -27), "critico");
    assert.equal(estadoNoMapa({ status: "Sem Energia" }, -27), "semEnergia");
    assert.equal(estadoNoMapa({ status: "LOSS" }, -27), "loss");
});

test("pontos: um por contrato (o pior), sem contrato fica de fora, sem localização é contado", () => {
    const cache = new Map([["10", [-23.31, -46.72, "Centro", 1]], ["11", [null, null, "", 1]]]);
    const r = montarPontos([
        { contrato: "10", idOlt: "a", status: "Online", rxOnu: -20, rxOlt: -22 },
        { contrato: "10", idOlt: "b", status: "Online", rxOnu: -28.04, rxOlt: -22, olt: "OLT-1", slot: 1, pon: 15 },
        { contrato: "11", idOlt: "c", status: "LOSS", rxOnu: -99.99 },
        { contrato: "12", idOlt: "d", status: "Online", rxOnu: -20 },
        { contrato: "", idOlt: "e", status: "Online", rxOnu: -20 },
    ], cache, -27);
    assert.equal(r.clientes, 3);
    assert.equal(r.semLocal, 2);
    assert.deepEqual(r.pontos, [[-23.31, -46.72, ESTADOS.indexOf("critico"), "10", "b", -28, 0, 0]]);
    assert.deepEqual(r.pons, ["OLT-1|1/15"]);
    assert.deepEqual(r.bairros, ["Centro"]);
    assert.equal(r.contagem.critico, 1);
    assert.equal(r.contagem.loss, 1);
    assert.equal(r.contagem.bom, 1);
});

test("leitura antiga dos equipamentos serve por até 12 h", async () => {
    const { leituraAproveitavel } = await import("../src/services/oltInsightsService.js");
    const agora = Date.parse("2026-12-15T12:00:00Z");
    assert.equal(leituraAproveitavel({ lidoEm: "2026-12-15T11:00:00Z", equipamentos: [] }, agora), true);
    assert.equal(leituraAproveitavel({ lidoEm: "2026-12-14T23:00:00Z", equipamentos: [] }, agora), false);
    assert.equal(leituraAproveitavel(null, agora), false);
});

test("busca de endereço: normaliza o retorno, usa cache e ignora consulta curta", async () => {
    const { buscarEndereco } = await import("../src/services/oltMapaService.js");
    let chamadas = 0;
    const buscar = async () => { chamadas += 1; return { ok: true, json: async () => [{ lat: "-23.36432", lon: "-46.74081", display_name: "Rua A, Caieiras" }, { lat: "x", lon: "y" }] }; };
    assert.deepEqual(await buscarEndereco("ab", { buscar }), []);
    const r = await buscarEndereco("Rua A 100 Caieiras", { buscar });
    assert.deepEqual(r, [{ lat: -23.36432, lng: -46.74081, nome: "Rua A, Caieiras" }]);
    await buscarEndereco("Rua A 100 Caieiras", { buscar });
    assert.equal(chamadas, 1);
});
