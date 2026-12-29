// Contratos que não têm ONU ligada na OLT Cloud, com a ONU que provavelmente é a deles.
// 58% das ONUs estão sem contrato (29/12/2026), mas o apelido traz endereço, caixa e nome do cliente:
// "CTO#FCO_LAGO_AZUL_AV_TONICO_LENCI_2270_CTO05_P2_NOME_DO_CLIENTE". Só leitura: quem corrige é a equipe, na OLT Cloud.
import { listarTodosEquipamentos } from "./oltInsightsService.js";
import { servicoInadimplencia } from "./inadimplenciaService.js";

export const palavras = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
const LIGACAO = new Set(["DE", "DA", "DO", "DOS", "DAS", "E"]);
const nomeUtil = (t) => palavras(t).filter((p) => p.length > 1 && !LIGACAO.has(p));
const COMUNS = new Set(["RUA", "AVENIDA", "AV", "ESTRADA", "RODOVIA", "ALAMEDA", "TRAVESSA", "VIELA", "PRACA", "JARDIM", "JD", "VILA", "VL", "PARQUE", "SP", "SAO", "PAULO", "ATE", "LADO", "PAR", "IMPAR"]);
const temContrato = (e) => /\d/.test(String(e?.contrato ?? ""));

/** ONUs sem contrato, por palavra do apelido (a base tem milhares dos dois lados: comparar todas com todas trava o servidor). Puro. */
export const indexarSemContrato = (equipamentos) => {
    const porPalavra = new Map();
    for (const e of equipamentos ?? []) {
        if (temContrato(e) || !e.apelido) continue;
        const item = { e, termos: new Set(palavras(e.apelido)) };
        for (const t of item.termos) (porPalavra.get(t) ?? porPalavra.set(t, []).get(t)).push(item);
    }
    return porPalavra;
};

/**
 * As ONUs que podem ser deste cliente, da mais provável para a menos. Exige o nome completo no apelido.
 * "alta" = a rua ou o número também bate; "conferir" = só o nome. Puro.
 */
export const onusProvaveis = ({ nome, endereco = "" }, indice) => {
    const n = nomeUtil(nome);
    if (n.length < 2) return [];
    const rara = n.map((p) => indice.get(p) ?? []).sort((a, b) => a.length - b.length)[0];
    const rua = [...new Set(nomeUtil(String(endereco).split(",")[0]))].filter((p) => !COMUNS.has(p) && !/^\d+$/.test(p));
    const numero = /,\s*(\d+)/.exec(endereco)?.[1] ?? "";
    return rara.filter(({ termos }) => n.every((p) => termos.has(p))).map(({ e, termos }) => {
        const naRua = rua.length > 0 && rua.filter((p) => termos.has(p)).length / rua.length >= 0.5, noNumero = !!numero && termos.has(numero);
        return { e, pontos: (naRua ? 2 : 0) + (noNumero ? 1 : 0), provas: ["nome", naRua && "rua", noNumero && "número"].filter(Boolean), certeza: naRua || noNumero ? "alta" : "conferir" };
    }).sort((a, b) => b.pontos - a.pontos || Number(b.e.status === "Online") - Number(a.e.status === "Online"));
};

/** Uma linha por contrato sem ONU. `chamado` vem da Agenda (com endereço); os demais, da base de faturas (só o nome). Puro. */
export const montarPendentes = ({ equipamentos, chamados = [], clientes = [] }) => {
    const ligados = new Set(equipamentos.filter(temContrato).map((e) => String(e.contrato)));
    const indice = indexarSemContrato(equipamentos);
    const pessoas = new Map();
    for (const c of clientes) pessoas.set(String(c.contrato), { ...c, contrato: String(c.contrato), chamado: false });
    for (const c of chamados) pessoas.set(String(c.contrato), { ...c, contrato: String(c.contrato), chamado: true });
    const linhas = [];
    for (const p of pessoas.values()) {
        if (!/^\d+$/.test(p.contrato) || ligados.has(p.contrato)) continue;
        const achadas = onusProvaveis(p, indice), melhor = achadas[0];
        // Duas ONUs igualmente boas: não dá para afirmar qual é.
        const empate = !!achadas[1] && achadas[1].pontos === melhor.pontos;
        linhas.push({
            contrato: p.contrato, nome: String(p.nome ?? ""), chamado: p.chamado,
            // Sem endereço para comparar, um nome que só existe em uma ONU acertou 805 de 815 (29/12/2026).
            // Com endereço que não bate, segue "conferir".
            certeza: !melhor ? "nenhuma" : empate ? "conferir" : achadas.length === 1 && !p.endereco ? "alta" : melhor.certeza,
            provas: melhor ? (achadas.length === 1 && !p.endereco ? ["nome, sem outro igual"] : melhor.provas) : [], outras: Math.max(0, achadas.length - 1),
            onu: melhor ? { serie: melhor.e.serie, olt: melhor.e.olt, slot: melhor.e.slot, pon: melhor.e.pon, status: melhor.e.status, apelido: melhor.e.apelido } : null,
        });
    }
    // A mesma ONU para dois contratos (dois pontos do mesmo cliente ou homônimos): alguém precisa conferir.
    const usos = new Map();
    for (const l of linhas) if (l.onu) usos.set(l.onu.serie, (usos.get(l.onu.serie) ?? 0) + 1);
    for (const l of linhas) if (l.onu && usos.get(l.onu.serie) > 1) { l.certeza = "conferir"; l.repetida = true; }
    const PESO = { alta: 0, conferir: 1, nenhuma: 2 };
    return linhas.sort((a, b) => Number(b.chamado) - Number(a.chamado) || PESO[a.certeza] - PESO[b.certeza] || Number(b.onu?.status !== "Online") - Number(a.onu?.status !== "Online") || Number(a.contrato) - Number(b.contrato));
};

export const resumoPorOlt = (equipamentos) => {
    const r = new Map();
    for (const e of equipamentos) {
        const o = r.get(e.olt) ?? r.set(e.olt, { olt: e.olt || "OLT não informada", total: 0, semContrato: 0 }).get(e.olt);
        o.total += 1;
        if (!temContrato(e)) o.semContrato += 1;
    }
    return [...r.values()].sort((a, b) => b.semContrato - a.semContrato);
};

const BASE_VALE_MS = 24 * 3600_000; // ler a base toda no SGP leva ~4 min: uma vez por dia basta para corrigir cadastro

export const cadastroPendente = async (chamados, { listar = listarTodosEquipamentos, base = servicoInadimplencia, agora = Date.now() } = {}) => {
    const { lidoEm, equipamentos } = await listar();
    let s = { dados: null, atualizando: null, erro: null };
    if (base.configurado()) {
        s = base.espiar();
        if (!s.atualizando && (!s.dados || agora - Date.parse(s.dados.geradoEm) > BASE_VALE_MS)) s = base.consultar({ forcar: true });
    }
    // Só quem tem fatura a vencer: contrato cancelado com dívida antiga não tem ONU para ligar.
    const clientes = (s.dados?.clientes ?? []).filter((c) => c.comFaturaAVencer).map((c) => ({ contrato: c.contrato, nome: c.nome }));
    return {
        atualizadoEm: lidoEm,
        // Leitura guardada antes desta versão não tem o apelido; a nova chega em segundo plano.
        semApelido: !equipamentos.some((e) => e.apelido),
        porOlt: resumoPorOlt(equipamentos),
        base: { lidaEm: s.dados?.geradoEm ?? null, lendo: s.atualizando ? { lidas: s.atualizando.lidas, total: s.atualizando.total } : null, erro: s.erro ?? null, contratos: clientes.length },
        pendentes: montarPendentes({ equipamentos, chamados, clientes }),
    };
};
