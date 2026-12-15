// Escalas: validação das entradas (puro, testável). A montagem e a conferência das regras ficam no Workspace.
export const escalasHabilitado = (env = process.env) => String(env.WORKSCAPE_ESCALAS_ENABLED || "").trim().toLowerCase() === "true";

export const GRUPOS = ["noc", "rua"];
export const EQUIPES = ["manutencao", "instalacao"]; // só para técnicos de rua
export const TIPOS_DIA = ["trabalho", "folga", "ferias", "atestado", "banco"]; // "banco" = folga que compensa banco de horas
export const DESTINOS_EXTRA = ["pagar", "banco"];

export const EDICAO_PADRAO = { modo: "todos", ids: [] };

/** Quem pode montar a escala. Modo "todos" (padrão por enquanto): qualquer pessoa da empresa. Modo "lista": admin, ids escolhidos no painel ou em WORKSCAPE_ESCALAS_EDITORES. Todos podem ver. */
export function podeEditarEscala(user, edicao = EDICAO_PADRAO, env = process.env) {
    if (!user) return false;
    if (user.perfil === "admin") return true;
    if ((edicao?.modo ?? "todos") === "todos") return true;
    const doEnv = String(env.WORKSCAPE_ESCALAS_EDITORES || "").split(",").map((x) => Number(x.trim())).filter(Boolean);
    return [...(edicao?.ids ?? []), ...doEnv].map(Number).includes(Number(user.id));
}

/** Permissões do painel de administração -> { modo, ids } limpo. */
export function limparEdicao(b = {}) {
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31))].slice(0, 200) : [];
    return { modo: b.modo === "lista" ? "lista" : "todos", ids };
}

/** Hora extra lançada: minutos (1 a 12 h), data, destino (pagar ou banco de horas) e motivo. */
export function limparExtra(b = {}) {
    const pessoaId = Number(b.pessoaId);
    if (!Number.isInteger(pessoaId) || pessoaId <= 0) return { erro: "Pessoa inválida." };
    if (!dataValida(b.data)) return { erro: "Data inválida." };
    const minutos = Number(b.minutos);
    if (!Number.isInteger(minutos) || minutos < 1 || minutos > 720) return { erro: "Informe de 1 minuto a 12 horas." };
    if (!DESTINOS_EXTRA.includes(b.destino)) return { erro: "Escolha se a hora extra será paga ou vai para o banco de horas." };
    const motivo = String(b.motivo ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null;
    return { pessoaId, data: b.data, minutos, destino: b.destino, motivo };
}

export const horaValida = (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export const dataValida = (v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T12:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export const mesValido = (v) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** Pessoa vinda do corpo da requisição -> objeto limpo, ou { erro }. */
export function limparPessoa(b = {}) {
    const nome = String(b.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (nome.length < 2) return { erro: "Informe o nome." };
    if (!GRUPOS.includes(b.grupo)) return { erro: "Grupo inválido (noc ou rua)." };
    const entrada = b.entrada ?? "08:00", saida = b.saida ?? "17:00";
    if (!horaValida(entrada) || !horaValida(saida)) return { erro: "Horário inválido (use HH:MM)." };
    const padrao = limparPadrao(b.padrao);
    if (padrao?.erro) return { erro: padrao.erro };
    const equipe = b.grupo === "rua" && EQUIPES.includes(b.equipe) ? b.equipe : null;
    return { nome, grupo: b.grupo, entrada, saida, padrao, equipe };
}

/** Modelo semanal: { inicio: segunda-feira âncora, semanas: [[dias de folga 0=dom..6=sab], ...] } (1 a 4 semanas em rodízio). Vazio/nulo = sem modelo. */
export function limparPadrao(b) {
    if (b === null || b === undefined || b === "") return null;
    let o = b;
    if (typeof b === "string") { try { o = JSON.parse(b); } catch { return { erro: "Modelo semanal inválido." }; } }
    if (!o || typeof o !== "object" || !Array.isArray(o.semanas)) return { erro: "Modelo semanal inválido." };
    if (o.semanas.length < 1 || o.semanas.length > 4) return { erro: "O rodízio vai de 1 a 4 semanas." };
    if (!dataValida(o.inicio)) return { erro: "Data de início do modelo inválida." };
    const semanas = [];
    for (const s of o.semanas) {
        if (!Array.isArray(s)) return { erro: "Modelo semanal inválido." };
        const dias = [...new Set(s.map(Number))].filter((n) => Number.isInteger(n) && n >= 0 && n <= 6).sort((a, c) => a - c);
        if (dias.length > 6) return { erro: "Cada semana precisa de pelo menos 1 dia de trabalho." };
        semanas.push(dias);
    }
    return { inicio: o.inicio, semanas };
}

/** Um dia da escala: tipo "limpar" (ou nulo) remove a marcação. */
export function limparDia(b = {}) {
    const pessoaId = Number(b.pessoaId);
    if (!Number.isInteger(pessoaId) || pessoaId <= 0) return { erro: "Pessoa inválida." };
    if (!dataValida(b.data)) return { erro: "Data inválida." };
    if (b.tipo === null || b.tipo === "limpar" || b.tipo === undefined) return { pessoaId, data: b.data, limpar: true };
    if (!TIPOS_DIA.includes(b.tipo)) return { erro: "Tipo de dia inválido." };
    let entrada = null, saida = null;
    if (b.tipo === "trabalho" && (b.entrada || b.saida)) {
        if (!horaValida(b.entrada) || !horaValida(b.saida)) return { erro: "Horário inválido (use HH:MM)." };
        entrada = b.entrada; saida = b.saida;
    }
    const nota = b.nota ? String(b.nota).replace(/\s+/g, " ").trim().slice(0, 200) : null;
    return { pessoaId, data: b.data, tipo: b.tipo, entrada, saida, nota };
}

/** Mínimo por dia da semana (0=domingo ... 6=sábado): 7 posições, número ou nulo. Sem nenhum valor, não guarda. */
const limparPorDia = (v) => {
    if (!Array.isArray(v)) return undefined;
    const l = Array.from({ length: 7 }, (_, i) => { const n = v[i]; return Number.isInteger(n) && n >= 0 && n <= 50 ? n : null; });
    return l.some((x) => x !== null) ? l : undefined;
};

const inteiro = (v, min, max, padrao) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : padrao; };

export const REGRAS_PADRAO = {
    jornadaMin: 480,
    diasTrabalhoSemana: 5,
    maxDiasSeguidos: 6,
    noc: { inicio: "08:00", fim: "22:00", minimo: { util: 1, sab: 1, dom: 1 } },
    rua: { minimo: { util: 3, sab: 1, dom: 0 } },
    conferirHorarios: false, // conferir se o NOC cobre a janela de horas (secundário; o foco é o dia da semana)
};

/** Regras do corpo -> regras completas; o que vier errado volta ao padrão. */
export function limparRegras(b = {}) {
    const p = REGRAS_PADRAO;
    const min = (o, base) => ({ util: inteiro(o?.util, 0, 50, base.util), sab: inteiro(o?.sab, 0, 50, base.sab), dom: inteiro(o?.dom, 0, 50, base.dom) });
    const inicio = horaValida(b.noc?.inicio) ? b.noc.inicio : p.noc.inicio;
    const fim = horaValida(b.noc?.fim) ? b.noc.fim : p.noc.fim;
    return {
        jornadaMin: inteiro(b.jornadaMin, 60, 720, p.jornadaMin),
        diasTrabalhoSemana: inteiro(b.diasTrabalhoSemana, 1, 7, p.diasTrabalhoSemana),
        maxDiasSeguidos: inteiro(b.maxDiasSeguidos, 1, 14, p.maxDiasSeguidos),
        noc: { inicio, fim: fim > inicio ? fim : p.noc.fim, minimo: min(b.noc?.minimo, p.noc.minimo), ...(limparPorDia(b.noc?.porDia) ? { porDia: limparPorDia(b.noc.porDia) } : {}) },
        rua: { minimo: min(b.rua?.minimo, p.rua.minimo), ...(limparPorDia(b.rua?.porDia) ? { porDia: limparPorDia(b.rua.porDia) } : {}) },
        conferirHorarios: b.conferirHorarios === true,
    };
}
