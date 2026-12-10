// Workscape Pulse | Calendário Colaborativo: regras puras (sem banco), testadas em test/calendarioLogica.test.js.

/** A chave geral. Lida a cada uso: desligada, nada do calendário responde nem toca no banco. */
export const calendarioHabilitado = (env = process.env) => String(env.WORKSCAPE_PULSE_CALENDAR_ENABLED || "").trim().toLowerCase() === "true";

export const PRIORIDADES = ["normal", "importante", "urgente"];
export const MAX_CONTEUDO = 8000;
export const MAX_COMENTARIO = 2000;

const FUSO = "America/Sao_Paulo";
const partesSP = (d = new Date()) => Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
        .formatToParts(d).map((p) => [p.type, p.value]),
);
/** "AAAA-MM-DD" de hoje em São Paulo. */
export const hojeSP = (d = new Date()) => { const p = partesSP(d); return `${p.year}-${p.month}-${p.day}`; };
/** "AAAA-MM-DD HH:MM:SS" agora em São Paulo (os lembretes são gravados nesse relógio). */
export const agoraSP = (d = new Date()) => { const p = partesSP(d); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`; };

/** Data operacional válida (AAAA-MM-DD, dia que existe no calendário) ou null. */
export function dataValida(v) {
    const s = String(v ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [a, m, d] = s.split("-").map(Number);
    if (a < 2000 || a > 2100) return null;
    const dt = new Date(Date.UTC(a, m - 1, d));
    return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? s : null;
}

/** Soma dias a uma data AAAA-MM-DD (sem fuso: é só calendário). */
export function somarDias(data, dias) {
    const [a, m, d] = data.split("-").map(Number);
    return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}
/** Mesmo dia N meses depois; se o mês não tem o dia (31), usa o último dia. */
export function somarMeses(data, meses) {
    const [a, m, d] = data.split("-").map(Number);
    const ultimo = new Date(Date.UTC(a, m - 1 + meses + 1, 0)).getUTCDate();
    return new Date(Date.UTC(a, m - 1 + meses, Math.min(d, ultimo))).toISOString().slice(0, 10);
}

/** Datas da repetição (sem a primeira). Máximo de 30 ocorrências no total. */
export function datasDaRepeticao(data, repetir, vezes) {
    const n = Math.min(30, Math.max(1, Number.parseInt(vezes, 10) || 1));
    const passo = { diario: (i) => somarDias(data, i), semanal: (i) => somarDias(data, 7 * i), mensal: (i) => somarMeses(data, i) }[repetir];
    if (!passo || n < 2) return [];
    return Array.from({ length: n - 1 }, (_, i) => passo(i + 1));
}

/**
 * Texto da anotação. Guardado como texto com marcações leves (**negrito**, _itálico_, ==destaque==,
 * "- " lista, "1. " lista numerada, "[ ] " checklist, links http(s), @[Nome](u:ID), OS#123).
 * O app desenha isso como elementos React, nunca como HTML: não há HTML para injetar.
 * Aqui só tiramos caracteres de controle, padronizamos quebras de linha e limitamos o tamanho.
 */
export function limparTexto(v, max = MAX_CONTEUDO) {
    const s = String(v ?? "")
        .replace(/\r\n?/g, "\n")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "")
        .replace(/\n{4,}/g, "\n\n\n")
        .trim();
    return s.length > max ? null : s;
}

/** Itens de checklist ("[ ] ..." ou "[x] ..." no começo da linha). O texto guarda todos desmarcados; quem marcou fica no banco. */
export function normalizarChecklist(texto) {
    let total = 0;
    const marcados = [];
    const linhas = texto.split("\n").map((l) => {
        const m = /^(\s*)\[( |x|X)\]\s/.exec(l);
        if (!m) return l;
        if (m[2] !== " ") marcados.push(total);
        total += 1;
        return `${m[1]}[ ] ${l.slice(m[0].length)}`;
    });
    return { texto: linhas.join("\n"), total, marcados };
}

/** IDs mencionados no formato @[Nome](u:ID), sem repetição, no máximo 20. */
export function mencoes(texto) {
    const ids = new Set();
    for (const m of String(texto).matchAll(/@\[[^\]\n]{1,80}\]\(u:(\d{1,9})\)/g)) {
        ids.add(Number(m[1]));
        if (ids.size >= 20) break;
    }
    return [...ids];
}

export const prioridadeValida = (v) => (PRIORIDADES.includes(v) ? v : null);
/** Número de OS: só dígitos, até 12. Vazio = sem OS. undefined = inválido. */
export function osValida(v) {
    if (v === null || v === undefined || v === "") return null;
    const s = String(v).trim().replace(/^#/, "");
    return /^\d{1,12}$/.test(s) ? s : undefined;
}
/** Lembrete "AAAA-MM-DDTHH:MM" (horário de São Paulo) → "AAAA-MM-DD HH:MM:00". Vazio = sem lembrete. undefined = inválido. */
export function lembreteValido(v) {
    if (v === null || v === undefined || v === "") return null;
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(String(v));
    if (!m || !dataValida(m[1]) || Number(m[2]) > 23 || Number(m[3]) > 59) return undefined;
    return `${m[1]} ${m[2]}:${m[3]}:00`;
}

/** Quem modera (fixa/exclui de outros): admin, setor de coordenação ou IDs em WORKSCAPE_PULSE_MODERADORES. */
export function podeModerar(user, env = process.env) {
    if (!user) return false;
    if (user.perfil === "admin") return true;
    if (/coordena/i.test(String(user.setor_nome || ""))) return true;
    const lista = String(env.WORKSCAPE_PULSE_MODERADORES || "").split(",").map((x) => Number(x.trim())).filter(Boolean);
    return lista.includes(Number(user.id));
}

/** Escapa curingas do LIKE. */
export const escaparLike = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);
