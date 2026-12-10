import test from "node:test";
import assert from "node:assert/strict";
import {
    agoraSP, calendarioHabilitado, dataValida, datasDaRepeticao, escaparLike, hojeSP, lembreteValido, limparTexto,
    mencoes, normalizarChecklist, osValida, podeModerar, somarDias, somarMeses,
} from "../src/services/calendarioLogica.js";

test("chave: só 'true' liga", () => {
    assert.equal(calendarioHabilitado({}), false);
    assert.equal(calendarioHabilitado({ WORKSCAPE_PULSE_CALENDAR_ENABLED: "false" }), false);
    assert.equal(calendarioHabilitado({ WORKSCAPE_PULSE_CALENDAR_ENABLED: "1" }), false);
    assert.equal(calendarioHabilitado({ WORKSCAPE_PULSE_CALENDAR_ENABLED: "true" }), true);
    assert.equal(calendarioHabilitado({ WORKSCAPE_PULSE_CALENDAR_ENABLED: " TRUE " }), true);
});

test("datas: valida, soma dias/meses e usa o fuso de São Paulo", () => {
    assert.equal(dataValida("2026-02-29"), null);
    assert.equal(dataValida("2028-02-29"), "2028-02-29");
    assert.equal(dataValida("2026-13-01"), null);
    assert.equal(dataValida("2026-1-01"), null);
    assert.equal(dataValida("'; DROP TABLE x"), null);
    assert.equal(somarDias("2026-12-31", 1), "2027-01-01");
    assert.equal(somarMeses("2026-01-31", 1), "2026-02-28");
    // 02:30 UTC de 11/12 ainda é 10/12 em São Paulo (UTC-3)
    const d = new Date("2026-12-11T02:30:00Z");
    assert.equal(hojeSP(d), "2026-12-10");
    assert.equal(agoraSP(d), "2026-12-10 23:30:00");
});

test("repetição: diária, semanal, mensal, no máximo 30", () => {
    assert.deepEqual(datasDaRepeticao("2026-12-10", "diario", 3), ["2026-12-11", "2026-12-12"]);
    assert.deepEqual(datasDaRepeticao("2026-12-10", "semanal", 2), ["2026-12-17"]);
    assert.deepEqual(datasDaRepeticao("2026-01-31", "mensal", 3), ["2026-02-28", "2026-03-31"]);
    assert.equal(datasDaRepeticao("2026-12-10", "diario", 999).length, 29);
    assert.deepEqual(datasDaRepeticao("2026-12-10", "anual", 5), []);
});

test("texto: tira controles, limita tamanho, HTML fica como texto", () => {
    assert.equal(limparTexto("  oi\r\nmundo\u0000‮  "), "oi\nmundo");
    assert.equal(limparTexto("a".repeat(8001)), null);
    assert.equal(limparTexto("<img src=x onerror=alert(1)>"), "<img src=x onerror=alert(1)>");
});

test("checklist: conta itens e devolve os marcados", () => {
    const r = normalizarChecklist("Pendências\n[ ] trocar ONU\n[x] ligar cliente\n- lista\n  [X] recolher");
    assert.equal(r.total, 3);
    assert.deepEqual(r.marcados, [1, 2]);
    assert.equal(r.texto, "Pendências\n[ ] trocar ONU\n[ ] ligar cliente\n- lista\n  [ ] recolher");
});

test("menções, OS, lembrete, LIKE", () => {
    assert.deepEqual(mencoes("@[Maria Souza](u:2) e @[Lucas](u:1) e @[Maria Souza](u:2) @[x](u:abc)"), [2, 1]);
    assert.equal(osValida("#12345"), "12345");
    assert.equal(osValida(""), null);
    assert.equal(osValida("12a"), undefined);
    assert.equal(lembreteValido("2026-12-11T08:30"), "2026-12-11 08:30:00");
    assert.equal(lembreteValido("2026-12-11T25:00"), undefined);
    assert.equal(lembreteValido(""), null);
    assert.equal(escaparLike("100%_a\\"), "100\\%\\_a\\\\");
});

test("moderação: admin, coordenação ou lista", () => {
    assert.equal(podeModerar({ id: 5, perfil: "usuario", setor_nome: "NOC" }, {}), false);
    assert.equal(podeModerar({ id: 5, perfil: "admin" }, {}), true);
    assert.equal(podeModerar({ id: 5, perfil: "usuario", setor_nome: "Coordenação Técnica" }, {}), true);
    assert.equal(podeModerar({ id: 5, perfil: "usuario" }, { WORKSCAPE_PULSE_MODERADORES: "3, 5" }), true);
});
