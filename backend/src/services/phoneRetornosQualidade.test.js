import test from "node:test";
import assert from "node:assert/strict";
import { calcularRetornos, chaveDoNumero, ehExterno } from "./phoneRetornosService.js";
import { classeDoCodigo, resumirQualidade, textoParaOperadora } from "./phoneQualidadeService.js";
import { validarChamada } from "./phoneService.js";

const AGORA = Date.parse("2026-12-01T15:00:00Z");
const min = (m) => new Date(AGORA - m * 60_000).toISOString();
let seq = 0;
const lig = (o) => ({ id: ++seq, usuario_id: 1, direcao: "in", numero: "11999990001", resultado: "nao_atendida", inicio: min(60), ...o });

test("externo = com DDD; ramal interno não entra", () => {
  assert.equal(ehExterno("11999990001"), true);
  assert.equal(ehExterno("(11) 99999-0001"), true);
  assert.equal(ehExterno("7781015"), false);
  assert.equal(chaveDoNumero("+55 (11) 99999-0001"), "99990001");
});

test("perdida de número externo vira tarefa do ramal, atrasada depois do prazo", () => {
  const t = calcularRetornos([lig({ inicio: min(45) })], { agora: AGORA, prazoMin: 30 });
  assert.equal(t.length, 1);
  assert.equal(t[0].usuarioId, 1);
  assert.equal(t[0].atrasada, true);
  assert.equal(t[0].atrasadaMin, 15);
  assert.equal(calcularRetornos([lig({ inicio: min(10) })], { agora: AGORA, prazoMin: 30 })[0].atrasada, false);
});

test("recusada e Não perturbe contam; ligação atendida e ramal interno não", () => {
  assert.equal(calcularRetornos([lig({ resultado: "rejeitada" })], { agora: AGORA }).length, 1);
  assert.equal(calcularRetornos([lig({ resultado: "nao_perturbe" })], { agora: AGORA }).length, 1);
  assert.equal(calcularRetornos([lig({ resultado: "atendida" })], { agora: AGORA }).length, 0);
  assert.equal(calcularRetornos([lig({ numero: "7781016" })], { agora: AGORA }).length, 0);
});

test("some quando alguém conversa com o número depois (qualquer pessoa, mesmo formato diferente)", () => {
  const perdida = lig({ inicio: min(50) });
  const retorno = lig({ usuario_id: 2, direcao: "out", numero: "(11) 99999-0001", resultado: "atendida", inicio: min(20) });
  assert.equal(calcularRetornos([perdida, retorno], { agora: AGORA }).length, 0);
  const cliente = lig({ direcao: "in", resultado: "atendida", inicio: min(5) });
  assert.equal(calcularRetornos([perdida, cliente], { agora: AGORA }).length, 0);
});

test("retorno que ninguém atendeu continua em aberto e conta a tentativa; várias perdidas viram uma tarefa", () => {
  const a = lig({ inicio: min(80) }), b = lig({ inicio: min(60) });
  const tentativa = lig({ direcao: "out", resultado: "nao_atendida", inicio: min(30) });
  const t = calcularRetornos([a, b, tentativa], { agora: AGORA });
  assert.equal(t.length, 1);
  assert.equal(t[0].vezes, 2);
  assert.equal(t[0].tentativasDeRetorno, 1);
});

test("perdida nova depois de uma conversa reabre a tarefa; dispensada some", () => {
  const velha = lig({ inicio: min(200) });
  const conversa = lig({ direcao: "out", resultado: "atendida", inicio: min(150) });
  const nova = lig({ inicio: min(40) });
  const t = calcularRetornos([velha, conversa, nova], { agora: AGORA });
  assert.equal(t.length, 1);
  assert.equal(t[0].callId, nova.id);
  assert.equal(calcularRetornos([velha, conversa, nova], { agora: AGORA, dispensadas: new Set([nova.id]) }).length, 0);
});

test("grupo de toque: colega atendeu 1 s antes da 'perdida' do outro ramal, a tarefa não nasce", () => {
  const atendida = lig({ usuario_id: 2, resultado: "atendida", inicio: min(30) });
  const perdidaDepois = lig({ usuario_id: 1, resultado: "nao_atendida", inicio: new Date(Date.parse(min(30)) + 1000).toISOString() });
  assert.equal(calcularRetornos([atendida, perdidaDepois], { agora: AGORA }).length, 0);
  // mas uma perdida bem depois (5 min) da conversa é outra ligação e vale
  const outra = lig({ usuario_id: 1, resultado: "nao_atendida", inicio: min(10) });
  assert.equal(calcularRetornos([atendida, outra], { agora: AGORA }).length, 1);
});

test("atrasadas primeiro", () => {
  const nova = lig({ numero: "11988880002", inicio: min(5) });
  const velha = lig({ numero: "11977770003", inicio: min(90) });
  assert.deepEqual(calcularRetornos([nova, velha], { agora: AGORA, prazoMin: 30 }).map((t) => t.numero), ["11977770003", "11988880002"]);
});

test("classes dos códigos SIP: linha, regra, destino", () => {
  assert.equal(classeDoCodigo(503), "linha");
  assert.equal(classeDoCodigo(408), "linha");
  assert.equal(classeDoCodigo(403), "regra");
  assert.equal(classeDoCodigo(486), "destino");
  assert.equal(classeDoCodigo(404), "destino");
  assert.equal(classeDoCodigo(480), "destino");
  assert.equal(classeDoCodigo(null), "sem_codigo");
  assert.equal(classeDoCodigo(418), "outros");
});

test("relatório de qualidade: taxas por hora/pessoa e separação por código", () => {
  const base = (o) => ({ usuario_id: 1, nome: "Ana", resultado: "atendida", codigo_sip: null, inicio: "2026-12-01T11:10:00Z", ...o }); // 11:10 UTC = 08h BRT
  const linhas = [
    ...Array.from({ length: 6 }, () => base({})),
    base({ resultado: "falhou", codigo_sip: 503 }), base({ resultado: "falhou", codigo_sip: 486 }),
    base({ resultado: "falhou", codigo_sip: 486 }), base({ resultado: "falhou" }),
    base({ nome: "Beto", usuario_id: 2, inicio: "2026-12-01T15:00:00Z" }),
  ];
  const r = resumirQualidade(linhas);
  assert.equal(r.total, 11);
  assert.equal(r.falhou, 4);
  assert.equal(r.classes.linha, 1);
  assert.equal(r.classes.destino, 2);
  assert.equal(r.semCodigo, 1);
  assert.equal(r.porHora.find((h) => h.chave === 8).total, 10);
  assert.equal(r.porHora.find((h) => h.chave === 12).total, 1);
  assert.equal(r.porPessoa[0].chave, "Ana");
  const texto = textoParaOperadora(r, { dias: 14 });
  assert.match(texto, /Ligações de saída: 11/);
  assert.doesNotMatch(texto, /Ana|Beto/); // sem nomes de funcionários
});

test("histórico aceita o código SIP e ignora valor absurdo", () => {
  const ok = validarChamada({ direcao: "out", numero: "11999990001", resultado: "falhou", duracaoSeg: 0, inicioMs: Date.now(), codigoSip: 503 });
  assert.equal(ok.codigoSip, 503);
  assert.equal(validarChamada({ direcao: "out", numero: "11999990001", resultado: "falhou", inicioMs: Date.now(), codigoSip: 9 }).codigoSip, null);
  assert.equal(validarChamada({ direcao: "out", numero: "11999990001", resultado: "falhou", inicioMs: Date.now() }).codigoSip, null);
});
