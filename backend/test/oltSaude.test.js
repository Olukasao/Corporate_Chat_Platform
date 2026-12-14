import test from "node:test";
import assert from "node:assert/strict";

process.env.OLTCLOUD_BASE_URL = "https://olt.example.test";
process.env.OLTCLOUD_TOKEN = "token-fixo";

const { faixaDoSinal, resumirBase, normalizarHistorico } = await import("../src/services/oltSaudeService.js");

test("faixa do sinal: bom, baixo, crítico, alto e sem leitura", () => {
    assert.equal(faixaDoSinal(-20, -22, -27), "bom");
    assert.equal(faixaDoSinal(-25.5, -24, -27), "baixo");
    assert.equal(faixaDoSinal(-27, -24, -27), "critico");
    assert.equal(faixaDoSinal(-22, -30.5, -27), "critico"); // subida bem pior
    assert.equal(faixaDoSinal(-6, -20, -27), "alto");
    assert.equal(faixaDoSinal(-99.99, -99.99, -27), "sem_leitura");
    assert.equal(faixaDoSinal(null, null, -27), "sem_leitura");
    assert.equal(faixaDoSinal(0, 0, -27), "sem_leitura"); // OLT que não mede devolve 0
});

test("resumo da base conta só cliente com contrato e ordena os piores", () => {
    const eq = (contrato, status, rxOnu, rxOlt = -24) => ({ idOlt: contrato || "x", contrato, serie: `S${contrato}`, status, olt: "OLT", slot: "1", pon: "2", rxOnu, rxOlt });
    const r = resumirBase([
        eq("1", "Online", -20),
        eq("2", "Online", -26),
        eq("3", "Online", -29),
        eq("4", "Online", -28),
        eq("5", "Offline", -99.99),
        eq("6", "online", -5),
        eq("7", "Online", -99.99, -99.99),
        eq("", "Online", -30), // sem contrato
    ], -27);
    assert.equal(r.total, 8);
    assert.equal(r.clientes, 7);
    assert.equal(r.semCliente, 1);
    assert.equal(r.online, 6);
    assert.equal(r.semContato, 1);
    assert.deepEqual(r.distribuicao, { bom: 1, baixo: 1, critico: 2, alto: 1, sem_leitura: 1 });
    assert.deepEqual(r.piores.map((p) => p.contrato), ["3", "4", "2"]);
    assert.equal(r.altos[0].contrato, "6");
});

test("histórico de sinal: ordena, troca -99,99 por vazio e usa horário de Brasília", () => {
    const h = normalizarHistorico({
        return: true,
        data: {
            days: 30,
            history: [
                { date: "2026-11-12", collected_at: "2026-11-12 01:51:28", device_rx: -24.09, device_tx: 1.98, olt_rx: -24.44, temperature: 41 },
                { date: "2026-11-11", collected_at: "2026-11-11 01:52:01", device_rx: -99.99, device_tx: 1.99, olt_rx: -24.21, temperature: 40 },
            ],
        },
    });
    assert.equal(h.length, 2);
    assert.equal(h[0].em, "2026-11-11T04:52:01.000Z");
    assert.equal(h[0].rxOnu, null);
    assert.equal(h[1].rxOnu, -24.09);
    assert.equal(h[1].temperatura, 41);
    assert.deepEqual(normalizarHistorico({ return: false }), []);
});
