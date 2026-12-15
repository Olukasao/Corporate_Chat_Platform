// Escalas: validação das entradas (puro, testável). A montagem e a conferência das regras ficam no Workspace.
export const escalasHabilitado = (env = process.env) => String(env.WORKSCAPE_ESCALAS_ENABLED || "").trim().toLowerCase() === "true";

export const GRUPOS = ["noc", "rua"];
export const TIPOS_DIA = ["trabalho", "folga", "ferias", "atestado"];

/** Quem pode montar a escala: administrador ou ids em WORKSCAPE_ESCALAS_EDITORES (ex.: "3,12"). Todos podem ver. */
export function podeEditarEscala(user, env = process.env) {
    if (!user) return false;
    if (user.perfil === "admin") return true;
    const lista = String(env.WORKSCAPE_ESCALAS_EDITORES || "").split(",").map((x) => Number(x.trim())).filter(Boolean);
    return lista.includes(Number(user.id));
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
    return { nome, grupo: b.grupo, entrada, saida };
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

const inteiro = (v, min, max, padrao) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : padrao; };

export const REGRAS_PADRAO = {
    diasTrabalhoSemana: 5,
    maxDiasSeguidos: 6,
    noc: { inicio: "08:00", fim: "22:00", minimo: { util: 1, sab: 1, dom: 1 } },
    rua: { minimo: { util: 3, sab: 1, dom: 0 } },
};

/** Regras do corpo -> regras completas; o que vier errado volta ao padrão. */
export function limparRegras(b = {}) {
    const p = REGRAS_PADRAO;
    const min = (o, base) => ({ util: inteiro(o?.util, 0, 50, base.util), sab: inteiro(o?.sab, 0, 50, base.sab), dom: inteiro(o?.dom, 0, 50, base.dom) });
    const inicio = horaValida(b.noc?.inicio) ? b.noc.inicio : p.noc.inicio;
    const fim = horaValida(b.noc?.fim) ? b.noc.fim : p.noc.fim;
    return {
        diasTrabalhoSemana: inteiro(b.diasTrabalhoSemana, 1, 7, p.diasTrabalhoSemana),
        maxDiasSeguidos: inteiro(b.maxDiasSeguidos, 1, 14, p.maxDiasSeguidos),
        noc: { inicio, fim: fim > inicio ? fim : p.noc.fim, minimo: min(b.noc?.minimo, p.noc.minimo) },
        rua: { minimo: min(b.rua?.minimo, p.rua.minimo) },
    };
}
