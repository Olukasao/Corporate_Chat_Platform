import test from "node:test";
import assert from "node:assert/strict";

process.env.OLTCLOUD_BASE_URL = "https://olt.example.test";
process.env.OLTCLOUD_TOKEN = "token-fixo";

const Q = await import("../src/services/oltQuedaMassaService.js");
const { montarIndice, afetadosPorContrato, detectarQuedas, descreverQueda, maiorRajada, corpoParaSite, REGRAS } = Q;

// Horário da OLT Cloud: Brasília sem fuso.
const AGORA = Date.parse("2026-12-23T15:00:00-03:00");
const olt = (min) => new Date(AGORA - min * 60_000 - 3 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

// Bairro "Centro": 20 casas perto da CTO A; "Vila Nova": 10 casas, 6 perto da CTO B.
const CTOS = [[-23.3, -46.7, 8, 0, "CTO-A", 0], [-23.32, -46.72, 8, 0, "CTO-B", 0], [-23.3001, -46.7001, 8, 0, "projetada", 1]];
const coords = new Map();
for (let i = 0; i < 20; i++) coords.set(String(100 + i), [-23.3 + i * 0.00002, -46.7, "Centro", 0]);
for (let i = 0; i < 6; i++) coords.set(String(200 + i), [-23.32 + i * 0.00002, -46.72, "Vila Nova", 0]);
for (let i = 6; i < 10; i++) coords.set(String(200 + i), [-23.33, -46.73, "Vila Nova", 0]);
coords.set("999", [null, null, "Centro", 0]);
const indice = montarIndice(coords, CTOS, []);

const bruto = (contrato, minAtras, status = "LOSS") => ({ external_client_contract_id: contrato, status, last_disconnection: olt(minAtras), olt_name: "OLT-1", slot: "1", pon: "3" });

test("índice: CTO mais próxima até 150 m (projetada não conta) e totais por área", () => {
    const a = indice.porContrato.get("100");
    assert.ok(a.cto);
    assert.equal(indice.infoCto.get(a.cto)[2], "CTO-A");
    assert.equal(indice.porContrato.get("206").cto, ""); // longe de qualquer CTO
    assert.equal(indice.totalBairro.get("centro"), 21);
    assert.equal(indice.totalCto.get(a.cto), 20);
});

test("rajada: maior grupo de quedas dentro da janela", () => {
    const m = 60_000;
    assert.deepEqual(maiorRajada([0, 5 * m, 6 * m, 40 * m, 41 * m], 20 * m), { n: 3, inicio: 0 });
    assert.equal(maiorRajada([], 20 * m).n, 0);
});

test("afetados: um por contrato, com a queda mais recente, sem contrato fica de fora", () => {
    const a = afetadosPorContrato([bruto("1", 30), bruto("1", 5, "Sem Energia"), { status: "LOSS" }, bruto("abc", 1)]);
    assert.equal(a.size, 1);
    assert.equal(a.get("1").estado, "semEnergia");
});

test("6+ do mesmo bairro em 20 min abre queda de BAIRRO (e não de caixa)", () => {
    const afetados = afetadosPorContrato(Array.from({ length: 9 }, (_, i) => bruto(String(100 + i), 10 + i)));
    const r = detectarQuedas({ afetados, indice, agora: AGORA });
    assert.deepEqual(r.novas, ["bairro:centro"]);
    const d = descreverQueda(r.ativas.get("bairro:centro"), { afetados, indice });
    assert.equal(d.afetados, 9);
    assert.equal(d.total, 21);
    assert.equal(d.leitura, "fibra");
    assert.deepEqual(d.pon, { olt: "OLT-1", slotPon: "1/3" });
    assert.equal(d.pontos.length, 9);
    assert.ok(!JSON.stringify(d).match(/nome_cliente|telefone|cpf/i));
});

test("3 da mesma caixa abre queda de CAIXA; 2 não abre; espalhados no tempo não abrem", () => {
    const quatro = afetadosPorContrato([0, 1, 2].map((i) => bruto(String(200 + i), 5 + i, "Sem Energia")));
    const r = detectarQuedas({ afetados: quatro, indice, agora: AGORA });
    assert.equal(r.novas.length, 1);
    assert.match(r.novas[0], /^cto:/);
    const d = descreverQueda(r.ativas.get(r.novas[0]), { afetados: quatro, indice });
    assert.equal(d.nome, "CTO CTO-B · Vila Nova");
    assert.equal(d.leitura, "energia");

    const tres = afetadosPorContrato([0, 1].map((i) => bruto(String(200 + i), 5 + i)));
    assert.equal(detectarQuedas({ afetados: tres, indice, agora: AGORA }).novas.length, 0);

    const espalhados = afetadosPorContrato([0, 1, 2, 3].map((i) => bruto(String(200 + i), 10 + i * 40)));
    assert.equal(detectarQuedas({ afetados: espalhados, indice, agora: AGORA }).novas.length, 0);
});

test("queda antiga (mais de 6 h) não abre queda nova", () => {
    const velhos = afetadosPorContrato(Array.from({ length: 10 }, (_, i) => bruto(String(100 + i), 7 * 60 + i)));
    assert.equal(detectarQuedas({ afetados: velhos, indice, agora: AGORA }).novas.length, 0);
});

test("queda aberta continua, cresce e normaliza quando quase todos voltam", () => {
    const todos = Array.from({ length: 10 }, (_, i) => bruto(String(100 + i), 10 + i));
    let r = detectarQuedas({ afetados: afetadosPorContrato(todos), indice, agora: AGORA });
    assert.equal(r.ativas.get("bairro:centro").membros.size, 10);

    // mais 2 caem depois: entram; não repete o aviso de "nova"
    const mais = [...todos, bruto("110", 2), bruto("111", 1)];
    r = detectarQuedas({ afetados: afetadosPorContrato(mais), indice, ativas: r.ativas, agora: AGORA + 60_000 });
    assert.deepEqual(r.novas, []);
    assert.equal(r.ativas.get("bairro:centro").pico, 12);

    // voltam quase todos: sobram 2 de 12 (< 20%) -> normaliza
    r = detectarQuedas({ afetados: afetadosPorContrato(mais.slice(0, 2)), indice, ativas: r.ativas, agora: AGORA + 120_000 });
    assert.equal(r.ativas.size, 0);
    assert.equal(r.normalizadas.length, 1);
    assert.equal(r.normalizadas[0].pico, 12);
});

test("site recebe só id, tipo, início e contratos", () => {
    const afetados = afetadosPorContrato(Array.from({ length: 9 }, (_, i) => bruto(String(100 + i), 10 + i)));
    const r = detectarQuedas({ afetados, indice, agora: AGORA });
    const corpo = corpoParaSite(r.ativas);
    assert.equal(corpo.quedas.length, 1);
    assert.deepEqual(Object.keys(corpo.quedas[0]).sort(), ["contratos", "id", "inicio", "tipo"]);
    assert.match(corpo.quedas[0].id, /^[a-z0-9:_-]{3,120}$/i);
    assert.ok(corpo.quedas[0].contratos.every((c) => /^\d+$/.test(c)));
});

test("bairro grande: 9 caídos mas menos de 15% dos clientes não é queda de bairro", () => {
    const grande = new Map(coords);
    for (let i = 0; i < 100; i++) grande.set(String(5000 + i), [-23.4, -46.8, "Centro", 0]);
    const idx = montarIndice(grande, [], []);
    const afetados = afetadosPorContrato(Array.from({ length: 9 }, (_, i) => bruto(String(100 + i), 10 + i)));
    assert.equal(detectarQuedas({ afetados, indice: idx, agora: AGORA }).novas.length, 0);
    assert.ok(REGRAS.fracaoMinBairro > 0);
});
