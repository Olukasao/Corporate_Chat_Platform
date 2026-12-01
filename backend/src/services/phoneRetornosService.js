// Fila de retorno de ligações perdidas.
// Uma ligação RECEBIDA de número externo que ninguém atendeu (perdida, recusada ou "Não perturbe") vira uma tarefa do ramal que ela
// tentou alcançar. A tarefa some sozinha quando alguém da empresa conversa com esse número depois (ligou de volta e foi atendido,
// ou o cliente ligou de novo e foi atendido). Não existe tabela de tarefas: a fila é calculada do histórico de chamadas, então
// nunca fica desatualizada. Só "dispensar" guarda algo (uma linha por ligação dispensada).
import db from "../db/db.js";
import { garantirSchemaPhone } from "./phoneService.js";

const PERDIDAS = new Set(["nao_atendida", "rejeitada", "nao_perturbe"]);
export const JANELA_DIAS = 3;
export const PRAZO_PADRAO_MIN = 30;
const TOLERANCIA_MS = 120_000;

const digitos = (n) => String(n ?? "").replace(/\D/g, "");
/** Telefone externo = com DDD (10 a 13 dígitos). Ramais internos (3 a 7 dígitos) não entram. */
export const ehExterno = (numero) => { const d = digitos(numero); return d.length >= 10 && d.length <= 13; };
/** Dois telefones são o mesmo se os 8 últimos dígitos coincidem (ignora DDD, 9º dígito e formatação). */
export const chaveDoNumero = (numero) => digitos(numero).slice(-8);

/**
 * `chamadas`: linhas de phone_calls (id, usuario_id, direcao, numero, resultado, inicio como Date ou ISO).
 * Devolve as tarefas em aberto, as atrasadas primeiro. `dispensadas`: Set de ids de ligação já dispensados.
 */
export function calcularRetornos(chamadas, { agora = Date.now(), prazoMin = PRAZO_PADRAO_MIN, dispensadas = new Set() } = {}) {
  const lista = (chamadas ?? [])
    .map((c) => ({ ...c, em: new Date(c.inicio).getTime(), chave: chaveDoNumero(c.numero) }))
    .filter((c) => Number.isFinite(c.em) && c.chave.length === 8)
    .sort((a, b) => a.em - b.em || a.id - b.id);
  const porNumero = new Map();
  for (const c of lista) { if (!porNumero.has(c.chave)) porNumero.set(c.chave, []); porNumero.get(c.chave).push(c); }

  const tarefas = [];
  for (const [chave, historico] of porNumero) {
    // Uma conversa de verdade (atendida, em qualquer sentido) resolve as perdidas que vieram ANTES dela, com tolerância de 2 min:
    // numa ligação que toca em vários ramais, o colega atende e a "perdida" dos outros é registrada logo depois (ou até antes).
    const ultimaConversa = historico.reduce((m, c) => (c.resultado === "atendida" ? Math.max(m, c.em) : m), 0);
    const pendentes = historico.filter((c) => c.direcao === "in" && PERDIDAS.has(c.resultado) && ehExterno(c.numero) && ultimaConversa < c.em - TOLERANCIA_MS);
    // Retorno que ninguém atendeu continua em aberto (só conta a tentativa).
    const tentativas = pendentes.length ? historico.filter((c) => c.direcao === "out" && c.resultado !== "atendida" && c.em > pendentes[0].em).length : 0;
    if (!pendentes.length) continue;
    const ultima = pendentes[pendentes.length - 1];
    if (dispensadas.has(Number(ultima.id))) continue;
    const prazoEm = ultima.em + prazoMin * 60_000;
    tarefas.push({
      callId: Number(ultima.id), usuarioId: Number(ultima.usuario_id), numero: ultima.numero, chave,
      resultado: ultima.resultado, vezes: pendentes.length, tentativasDeRetorno: tentativas,
      desde: new Date(pendentes[0].em).toISOString(), ultimaEm: new Date(ultima.em).toISOString(),
      prazoEm: new Date(prazoEm).toISOString(), atrasadaMin: Math.max(0, Math.round((agora - prazoEm) / 60_000)), atrasada: agora > prazoEm,
    });
  }
  return tarefas.sort((a, b) => Number(b.atrasada) - Number(a.atrasada) || Date.parse(a.ultimaEm) - Date.parse(b.ultimaEm));
}

let tabelaPronta = null;
const garantirTabela = () => (tabelaPronta ??= (async () => {
  await garantirSchemaPhone();
  await db.query(`CREATE TABLE IF NOT EXISTS phone_retorno_dispensa (
    empresa_id INT NOT NULL, call_id BIGINT NOT NULL, usuario_id INT NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (empresa_id, call_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
})().catch((e) => { tabelaPronta = null; throw e; }));

const prazoDaEmpresa = () => Math.max(5, Math.min(24 * 60, Number(process.env.PHONE_RETORNO_PRAZO_MIN) || PRAZO_PADRAO_MIN));

/** Fila em aberto da empresa (todas as pessoas). `usuarioId` filtra só as tarefas de uma pessoa. */
export async function listarRetornos(empresaId, { usuarioId = null, agora = Date.now() } = {}) {
  await garantirTabela();
  const [chamadas] = await db.query(
    "SELECT id, usuario_id, direcao, numero, resultado, inicio FROM phone_calls WHERE empresa_id = ? AND inicio >= ? ORDER BY inicio ASC LIMIT 6000",
    [empresaId, new Date(agora - JANELA_DIAS * 86400_000)]);
  const [dispensa] = await db.query("SELECT call_id FROM phone_retorno_dispensa WHERE empresa_id = ?", [empresaId]);
  const tarefas = calcularRetornos(chamadas, { agora, prazoMin: prazoDaEmpresa(), dispensadas: new Set(dispensa.map((d) => Number(d.call_id))) });
  return usuarioId ? tarefas.filter((t) => t.usuarioId === Number(usuarioId)) : tarefas;
}

/** A pessoa só dispensa tarefa que é dela; o administrador dispensa qualquer uma. Devolve se algo foi dispensado. */
export async function dispensarRetorno({ empresaId, callId, usuario, admin = false }) {
  await garantirTabela();
  const tarefas = await listarRetornos(empresaId, { usuarioId: admin ? null : usuario.id });
  const alvo = tarefas.find((t) => t.callId === Number(callId));
  if (!alvo) return false;
  await db.query("INSERT IGNORE INTO phone_retorno_dispensa (empresa_id, call_id, usuario_id) VALUES (?, ?, ?)", [empresaId, alvo.callId, usuario.id]);
  return true;
}
