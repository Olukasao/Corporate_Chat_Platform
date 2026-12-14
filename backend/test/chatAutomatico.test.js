import test from "node:test";
import assert from "node:assert/strict";
import { validarAgendamento, AGENDADA_MAX_DIAS } from "../src/services/chatAutomaticoService.js";
import { textoRespostaAutomatica, limparRecado, situacaoEfetiva } from "../src/services/situacaoService.js";

const agora = Date.parse("2026-12-14T15:00:00Z");
const base = { destino_tipo: "grupo", destino_id: 4, mensagem: "  Bom dia, equipe!  " };

test("agendamento: limpa o texto e aceita horário futuro", () => {
    const v = validarAgendamento({ ...base, enviar_em: "2026-12-15T11:00:00Z" }, agora);
    assert.equal(v.texto, "Bom dia, equipe!");
    assert.equal(v.destinoTipo, "grupo");
    assert.equal(v.destinoId, 4);
});

test("agendamento: recusa passado, longe demais, vazio e destino inválido", () => {
    assert.throws(() => validarAgendamento({ ...base, enviar_em: "2026-12-14T14:59:00Z" }, agora), /1 minuto/);
    assert.throws(() => validarAgendamento({ ...base, enviar_em: new Date(agora + (AGENDADA_MAX_DIAS + 1) * 86_400_000).toISOString() }, agora), /dias/);
    assert.throws(() => validarAgendamento({ ...base, mensagem: "   ", enviar_em: "2026-12-15T11:00:00Z" }, agora), /Escreva/);
    assert.throws(() => validarAgendamento({ ...base, destino_tipo: "canal", enviar_em: "2026-12-15T11:00:00Z" }, agora), /Destino/);
    assert.throws(() => validarAgendamento({ ...base, destino_id: "abc", enviar_em: "2026-12-15T11:00:00Z" }, agora), /Destino/);
    assert.throws(() => validarAgendamento({ ...base, enviar_em: "amanhã" }, agora), /Horário/);
});

test("resposta automática: texto com hora de Brasília e recado", () => {
    assert.equal(
        textoRespostaAutomatica({ situacao: "almoco", ate: "2026-12-14T16:00:00Z", recado: "Volto já!" }),
        "🤖 Resposta automática: Em almoço até 13:00. Volto já!",
    );
    assert.equal(textoRespostaAutomatica({ situacao: "visita", ate: null, recado: null }), "🤖 Resposta automática: Em visita. Respondo assim que puder.");
    assert.equal(textoRespostaAutomatica({ situacao: "ligacao" }), null);
});

test("recado: uma linha, sem sobras, até 140 caracteres", () => {
    assert.equal(limparRecado("  Volto\n às   13h "), "Volto às 13h");
    assert.equal(limparRecado("   "), null);
    assert.equal(limparRecado("x".repeat(300)).length, 140);
});

test("situação em ligação não responde automaticamente", () => {
    const ef = situacaoEfetiva({ manual: "almoco", responder: 1, recado: "oi", ligacaoDesde: agora - 1000 }, agora);
    assert.equal(ef.situacao, "ligacao");
    assert.equal(ef.responder, false);
    assert.equal(situacaoEfetiva({ manual: "almoco", responder: 1 }, agora).responder, true);
});
