import test from "node:test";
import assert from "node:assert/strict";
import { limparPadrao, REGRAS_PADRAO, escalasHabilitado, limparDia, limparEdicao, limparExtra, limparPessoa, limparRegras, mesValido, podeEditarEscala } from "../src/services/escalasLogica.js";

test("chave desligada por padrão e só 'true' liga", () => {
    assert.equal(escalasHabilitado({}), false);
    assert.equal(escalasHabilitado({ WORKSCAPE_ESCALAS_ENABLED: "1" }), false);
    assert.equal(escalasHabilitado({ WORKSCAPE_ESCALAS_ENABLED: "true" }), true);
});

test("edita: por enquanto todos; no modo lista só admin, ids escolhidos e a lista do ambiente", () => {
    assert.equal(podeEditarEscala({ id: 6, perfil: "user" }, undefined, {}), true);
    assert.equal(podeEditarEscala({ id: 6, perfil: "user" }, { modo: "todos", ids: [] }, {}), true);
    assert.equal(podeEditarEscala({ id: 6, perfil: "user" }, { modo: "lista", ids: [] }, {}), false);
    assert.equal(podeEditarEscala({ id: 6, perfil: "user" }, { modo: "lista", ids: [6] }, {}), true);
    assert.equal(podeEditarEscala({ id: 5, perfil: "user" }, { modo: "lista", ids: [] }, { WORKSCAPE_ESCALAS_EDITORES: "3, 5" }), true);
    assert.equal(podeEditarEscala({ id: 1, perfil: "admin" }, { modo: "lista", ids: [] }, {}), true);
    assert.equal(podeEditarEscala(null, undefined, {}), false);
});

test("permissões do painel: modo inválido vira todos e ids sujos são descartados", () => {
    assert.deepEqual(limparEdicao({}), { modo: "todos", ids: [] });
    assert.deepEqual(limparEdicao({ modo: "lista", ids: [3, "4", 3, -1, "x", 1.5] }), { modo: "lista", ids: [3, 4] });
    assert.equal(limparEdicao({ modo: "qualquer" }).modo, "todos");
});

test("hora extra: minutos, data, destino e motivo", () => {
    assert.deepEqual(limparExtra({ pessoaId: 2, data: "2026-12-15", minutos: 90, destino: "banco", motivo: "  queda   na rede " }), { pessoaId: 2, data: "2026-12-15", minutos: 90, destino: "banco", motivo: "queda na rede" });
    assert.ok(limparExtra({ pessoaId: 2, data: "2026-12-15", minutos: 0, destino: "pagar" }).erro);
    assert.ok(limparExtra({ pessoaId: 2, data: "2026-12-15", minutos: 721, destino: "pagar" }).erro);
    assert.ok(limparExtra({ pessoaId: 2, data: "2026-12-15", minutos: 60, destino: "outro" }).erro);
    assert.ok(limparExtra({ pessoaId: 0, data: "2026-12-15", minutos: 60, destino: "pagar" }).erro);
    assert.ok(limparExtra({ pessoaId: 2, data: "2026-02-31", minutos: 60, destino: "pagar" }).erro);
});

test("pessoa: nome, grupo e horário são conferidos", () => {
    assert.deepEqual(limparPessoa({ nome: "  Ana   Lima ", grupo: "noc", entrada: "10:00", saida: "19:00" }), { nome: "Ana Lima", grupo: "noc", entrada: "10:00", saida: "19:00", padrao: null, equipe: null });
    assert.ok(limparPessoa({ nome: "A", grupo: "noc" }).erro);
    assert.ok(limparPessoa({ nome: "Ana", grupo: "outro" }).erro);
    assert.ok(limparPessoa({ nome: "Ana", grupo: "rua", entrada: "25:00" }).erro);
});

test("dia: tipo, data e horário; limpar remove", () => {
    assert.deepEqual(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "folga" }), { pessoaId: 1, data: "2026-12-15", tipo: "folga", entrada: null, saida: null, nota: null });
    assert.equal(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "limpar" }).limpar, true);
    assert.equal(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "trabalho", entrada: "12:00", saida: "21:00" }).entrada, "12:00");
    assert.ok(limparDia({ pessoaId: 1, data: "2026-02-30", tipo: "folga" }).erro);
    assert.ok(limparDia({ pessoaId: 0, data: "2026-12-15", tipo: "folga" }).erro);
    assert.ok(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "viagem" }).erro);
    assert.equal(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "banco" }).tipo, "banco");
    assert.ok(limparDia({ pessoaId: 1, data: "2026-12-15", tipo: "trabalho", entrada: "12:00" }).erro);
});

test("regras: o que vem errado volta ao padrão", () => {
    assert.deepEqual(limparRegras({}), REGRAS_PADRAO);
    const r = limparRegras({ diasTrabalhoSemana: 9, maxDiasSeguidos: 5, noc: { inicio: "09:00", fim: "08:00", minimo: { util: 2, sab: -1 } } });
    assert.equal(r.diasTrabalhoSemana, 5);
    assert.equal(r.maxDiasSeguidos, 5);
    assert.equal(r.noc.fim, "22:00");
    assert.equal(r.noc.minimo.util, 2);
    assert.equal(r.noc.minimo.sab, 1);
    assert.equal(mesValido("2026-12"), true);
    assert.equal(mesValido("2026-13"), false);
});

test("modelo semanal: valida rodízio, dias e data", () => {
    assert.equal(limparPadrao(null), null);
    assert.deepEqual(limparPadrao({ inicio: "2026-12-14", semanas: [[1, 1, 0], [6, 2]] }), { inicio: "2026-12-14", semanas: [[0, 1], [2, 6]] });
    assert.ok(limparPadrao({ inicio: "2026-12-14", semanas: [] }).erro);
    assert.ok(limparPadrao({ inicio: "2026-12-14", semanas: [[], [], [], [], []] }).erro);
    assert.ok(limparPadrao({ inicio: "xx", semanas: [[1]] }).erro);
    assert.ok(limparPadrao({ inicio: "2026-12-14", semanas: [[0, 1, 2, 3, 4, 5, 6]] }).erro);
    assert.deepEqual(limparPessoa({ nome: "Ana", grupo: "noc", padrao: JSON.stringify({ inicio: "2026-12-14", semanas: [[1]] }) }).padrao, { inicio: "2026-12-14", semanas: [[1]] });
    assert.ok(limparPessoa({ nome: "Ana", grupo: "noc", padrao: { inicio: "2026-12-14", semanas: "x" } }).erro);
});

test("regras: conferirHorarios é opcional e começa desligado", () => {
    assert.equal(limparRegras({}).conferirHorarios, false);
    assert.equal(limparRegras({ conferirHorarios: true }).conferirHorarios, true);
    assert.equal(limparRegras({ conferirHorarios: "sim" }).conferirHorarios, false);
});

test("equipe só vale para técnico de rua", () => {
    assert.equal(limparPessoa({ nome: "Ana", grupo: "rua", equipe: "instalacao" }).equipe, "instalacao");
    assert.equal(limparPessoa({ nome: "Ana", grupo: "noc", equipe: "instalacao" }).equipe, null);
    assert.equal(limparPessoa({ nome: "Ana", grupo: "rua", equipe: "x" }).equipe, null);
});

test("regras: mínimo por dia da semana é opcional e validado", () => {
    assert.equal(limparRegras({}).rua.porDia, undefined);
    assert.deepEqual(limparRegras({ rua: { porDia: [0, 5, "x", null, 3, 99, 2] } }).rua.porDia, [0, 5, null, null, 3, null, 2]);
    assert.equal(limparRegras({ rua: { porDia: [null, null] } }).rua.porDia, undefined);
    assert.deepEqual(limparRegras({}), REGRAS_PADRAO);
});
