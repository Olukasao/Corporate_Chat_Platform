import test from "node:test";
import assert from "node:assert/strict";
import { normalizarAndamento, selecionarMudancas, selecionarParados } from "../src/services/contratacoesPendentesService.js";

test("andamento: normaliza, ignora status desconhecido/novo e ordena pelo mais recente", () => {
  const out = normalizarAndamento({ items: [
    { id: 1, protocol: "AC1", customerName: "Ana", planName: "800", city: "Caieiras", createdAt: "2026-11-01", updatedAt: "2026-11-02", status: "em_atendimento", assignedAdminName: "Bia" },
    { id: 2, protocol: "AC2", customerName: "Caio", status: "cancelado", updatedAt: "2026-11-05", cancelReason: "cliente desistiu" },
    { id: 3, status: "novo", updatedAt: "2026-11-06" },
    { id: "x", status: "contratado" },
  ] });
  assert.deepEqual(out.map((i) => i.id), [2, 1]);
  assert.equal(out[0].motivo, "cliente desistiu");
  assert.equal(out[1].responsavel, "Bia");
  assert.equal(out[1].motivo, null);
});

test("mudanças: primeira leitura não avisa; depois só quem trocou de situação", () => {
  const a = [{ id: 1, status: "em_atendimento" }, { id: 2, status: "contratado" }];
  assert.deepEqual(selecionarMudancas(a, null), []);
  const antes = new Map([[1, "em_atendimento"], [2, "agendado"]]);
  const m = selecionarMudancas(a, antes);
  assert.equal(m.length, 1);
  assert.equal(m[0].id, 2);
  assert.equal(m[0].anterior, "agendado");
  assert.deepEqual(selecionarMudancas([{ id: 9, status: "cancelado" }], antes), []); // pedido que nunca vimos não é mudança
});

test("parados: só os com 2h ou mais e ainda não avisados", () => {
  const agora = Date.parse("2026-11-17T15:00:00Z");
  const itens = [
    { id: 1, criadoEm: "2026-11-17T12:30:00Z" },
    { id: 2, criadoEm: "2026-11-17T14:30:00Z" },
    { id: 3, criadoEm: "2026-11-17T10:00:00Z" },
  ];
  assert.deepEqual(selecionarParados(itens, new Set([3]), agora).map((i) => i.id), [1]);
});

test("mudanças: pedido que estava 'novo' e foi assumido conta como mudança", () => {
  const antes = new Map([[7, "novo"]]);
  const m = selecionarMudancas([{ id: 7, status: "em_atendimento" }], antes);
  assert.equal(m[0].anterior, "novo");
});
