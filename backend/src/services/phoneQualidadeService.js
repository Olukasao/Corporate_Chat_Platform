// Relatório de qualidade da linha: das ligações de SAÍDA, quantas deram erro, por hora, por dia, por pessoa e por tipo de erro.
// Importante: "falhou" é qualquer resposta de erro da central, inclusive número inexistente, ocupado ou desligado, que NÃO são
// defeito da operadora. Por isso o relatório separa pelo código SIP (guardado a partir da versão 0.6.95 do Workspace):
//   linha    = problema do lado da central/operadora (timeout, erro interno, indisponível);
//   regra    = a central recusou por autorização ou bloqueio (credencial, permissão de discagem);
//   destino  = o outro lado (número que não existe, ocupado, desligado, recusou).
// Ligações antigas, sem código, entram nos totais mas não podem ser classificadas.
import db from "../db/db.js";
import { garantirSchemaPhone } from "./phoneService.js";

export const CLASSES = {
  linha: { rotulo: "Linha / central", codigos: [408, 500, 502, 503, 504] },
  regra: { rotulo: "Autorização ou bloqueio", codigos: [401, 403, 407] },
  destino: { rotulo: "Destino (inexistente, ocupado ou recusou)", codigos: [404, 410, 480, 484, 485, 486, 600, 603, 604, 606] },
};
// 480 ("temporariamente indisponível") conta como destino: é o aparelho de quem recebe que não está alcançável.
export const classeDoCodigo = (codigo) => {
  const c = Number(codigo);
  if (!Number.isInteger(c) || c < 100) return "sem_codigo";
  for (const [k, v] of Object.entries(CLASSES)) if (v.codigos.includes(c)) return k;
  return c >= 400 ? "outros" : "sem_erro";
};

const BRT = -3; // sem horário de verão
const horaBrt = (d) => ((new Date(d).getUTCHours() + BRT) % 24 + 24) % 24;
const diaBrt = (d) => new Date(new Date(d).getTime() + BRT * 3600_000).toISOString().slice(0, 10);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/** `linhas`: ligações de saída (usuario_id, nome, resultado, codigo_sip, inicio). */
export function resumirQualidade(linhas) {
  const total = linhas.length;
  const falhas = linhas.filter((l) => l.resultado === "falhou");
  const agrupar = (chave) => {
    const m = new Map();
    for (const l of linhas) {
      const k = chave(l);
      const a = m.get(k) ?? { chave: k, total: 0, falhou: 0 };
      a.total += 1; if (l.resultado === "falhou") a.falhou += 1;
      m.set(k, a);
    }
    return [...m.values()].map((a) => ({ ...a, taxa: pct(a.falhou, a.total) }));
  };
  const porHora = agrupar((l) => horaBrt(l.inicio)).sort((a, b) => a.chave - b.chave);
  const porDia = agrupar((l) => diaBrt(l.inicio)).sort((a, b) => a.chave.localeCompare(b.chave));
  const porPessoa = agrupar((l) => l.nome || `Usuário ${l.usuario_id}`).sort((a, b) => b.total - a.total);
  const classes = { linha: 0, regra: 0, destino: 0, outros: 0, sem_codigo: 0 };
  const codigos = new Map();
  for (const l of falhas) {
    const k = classeDoCodigo(l.codigo_sip);
    classes[k === "sem_erro" ? "outros" : k] += 1;
    if (Number.isInteger(Number(l.codigo_sip)) && Number(l.codigo_sip) >= 100) codigos.set(Number(l.codigo_sip), (codigos.get(Number(l.codigo_sip)) ?? 0) + 1);
  }
  const comCodigo = falhas.length - classes.sem_codigo;
  const picos = [...porHora].filter((h) => h.total >= 10).sort((a, b) => b.taxa - a.taxa).slice(0, 3);
  return {
    total, falhou: falhas.length, taxaFalha: pct(falhas.length, total),
    atendidas: linhas.filter((l) => l.resultado === "atendida").length,
    classes, comCodigo, semCodigo: classes.sem_codigo,
    taxaLinha: comCodigo ? pct(classes.linha, linhas.filter((l) => Number.isInteger(Number(l.codigo_sip))).length) : null,
    codigos: [...codigos].map(([codigo, n]) => ({ codigo, n, classe: classeDoCodigo(codigo) })).sort((a, b) => b.n - a.n),
    porHora, porDia, porPessoa, picos,
  };
}

/** Texto pronto para mandar à operadora: só números, sem nome de funcionário nem de cliente. */
export function textoParaOperadora(r, { dias, empresa = "Acessanet" }) {
  const linhas = [`Relatório de qualidade da linha — ${empresa} — últimos ${dias} dias`, ""];
  linhas.push(`Ligações de saída: ${r.total}. Com erro da central: ${r.falhou} (${String(r.taxaFalha).replace(".", ",")}%).`);
  if (r.comCodigo) {
    linhas.push(`Das ${r.comCodigo} com erro e código registrado: ${r.classes.linha} do lado da linha/central, ${r.classes.regra} de autorização ou bloqueio, ${r.classes.destino} do destino, ${r.classes.outros} de outros tipos.`);
    if (r.codigos.length) linhas.push(`Códigos mais frequentes: ${r.codigos.slice(0, 5).map((c) => `${c.codigo} (${c.n}x)`).join(", ")}.`);
  } else linhas.push("Ainda não há códigos de erro registrados para classificar as falhas.");
  if (r.picos.length) linhas.push(`Horários com mais falhas (horário de Brasília): ${r.picos.map((p) => `${String(p.chave).padStart(2, "0")}h (${String(p.taxa).replace(".", ",")}% de ${p.total})`).join(", ")}.`);
  return linhas.join("\n");
}

export async function qualidadeDaLinha(empresaId, dias) {
  await garantirSchemaPhone();
  const d = Math.max(1, Math.min(90, Math.trunc(Number(dias)) || 14));
  const [linhas] = await db.query(
    `SELECT c.usuario_id, u.nome, c.resultado, c.codigo_sip, c.inicio FROM phone_calls c JOIN usuarios u ON u.id = c.usuario_id
     WHERE c.empresa_id = ? AND c.direcao = 'out' AND c.inicio >= (NOW() - INTERVAL ? DAY) LIMIT 60000`, [empresaId, d]);
  const r = resumirQualidade(linhas);
  return { dias: d, ...r, textoOperadora: textoParaOperadora(r, { dias: d }) };
}
