// Saúde do sinal da base (painel) e ficha da ONU com histórico de 30 dias, em cima da OLT Cloud (SOMENTE LEITURA).
// Nada aqui devolve senha, login PPPoE ou endereço: só contrato, série, OLT/PON, sinal e horários.
import { get, texto, numero } from "./oltCloudService.js";
import { limiteSinal, listarTodosEquipamentos, lerDataOlt, oltsSemColeta } from "./oltInsightsService.js";

/** Acima disso o sinal está forte demais (risco de saturar o receptor da ONU). */
export const LIMITE_ALTO_DBM = -8;
const SEM_LEITURA = -90; // a OLT Cloud usa -99,99 quando não há leitura
// Algumas OLTs (ex.: SRP) devolvem 0 quando não medem: potência recebida real é sempre negativa.
const valida = (v) => Number.isFinite(v) && v > SEM_LEITURA && v < 0;
const online = (e) => String(e?.status ?? "").trim().toLowerCase() === "online";
const temContrato = (e) => /\d/.test(String(e?.contrato ?? ""));

/**
 * Faixa do sinal de uma ONU online: bom, baixo (atenção), critico, alto (forte demais) ou sem_leitura.
 * Mesmo critério das outras telas: RX da ONU <= limite é crítico; até 2 dB acima do limite é baixo.
 * O RX da OLT (subida) conta só quando é bem pior (3 dB abaixo do limite).
 */
export const faixaDoSinal = (rxOnu, rxOlt, dbm) => {
    const onu = valida(rxOnu) ? rxOnu : null;
    const olt = valida(rxOlt) ? rxOlt : null;
    if (onu === null && olt === null) return "sem_leitura";
    if (onu !== null && onu > LIMITE_ALTO_DBM) return "alto";
    if ((onu !== null && onu <= dbm) || (olt !== null && olt <= dbm - 3)) return "critico";
    if ((onu !== null && onu <= dbm + 2) || (olt !== null && olt <= dbm - 1)) return "baixo";
    return "bom";
};

const linha = (e) => ({
    idOlt: e.idOlt,
    contrato: e.contrato,
    serie: e.serie,
    olt: e.olt,
    slot: e.slot,
    pon: e.pon,
    status: e.status,
    rxOnu: valida(e.rxOnu) ? e.rxOnu : null,
    rxOlt: valida(e.rxOlt) ? e.rxOlt : null,
});

/** Números do painel a partir da lista de equipamentos (puro, para teste). */
export const resumirBase = (equipamentos, dbm) => {
    const r = {
        total: equipamentos.length,
        clientes: 0,
        online: 0,
        semContato: 0,
        semCliente: 0,
        distribuicao: { bom: 0, baixo: 0, critico: 0, alto: 0, sem_leitura: 0 },
        piores: [],
        altos: [],
    };
    const candidatos = [];
    for (const e of equipamentos) {
        if (!temContrato(e)) { r.semCliente += 1; continue; }
        r.clientes += 1;
        if (!online(e)) { r.semContato += 1; continue; }
        r.online += 1;
        const f = faixaDoSinal(e.rxOnu, e.rxOlt, dbm);
        r.distribuicao[f] += 1;
        if (f === "critico" || f === "baixo") candidatos.push(e);
        if (f === "alto") r.altos.push(linha(e));
    }
    const chave = (e) => (valida(e.rxOnu) ? e.rxOnu : valida(e.rxOlt) ? e.rxOlt + 3 : 0);
    r.piores = candidatos.sort((a, b) => chave(a) - chave(b)).slice(0, 25).map(linha);
    r.altos = r.altos.sort((a, b) => (b.rxOnu ?? 0) - (a.rxOnu ?? 0)).slice(0, 25);
    return r;
};

export const obterSaudeBase = async ({ dbm } = {}) => {
    const limite = limiteSinal(dbm);
    const { lidoEm, equipamentos } = await listarTodosEquipamentos();
    return { atualizadoEm: lidoEm, limite, limiteAlto: LIMITE_ALTO_DBM, ...resumirBase(equipamentos, limite), semColeta: oltsSemColeta(equipamentos) };
};

/** Busca por série ou contrato na lista em cache (até 20 resultados). */
export const buscarOnus = async (termo) => {
    const t = String(termo ?? "").trim().toUpperCase().slice(0, 40);
    if (t.length < 3) return [];
    const { equipamentos } = await listarTodosEquipamentos();
    const soDigitos = /^\d+$/.test(t);
    const achados = equipamentos.filter((e) =>
        (soDigitos && String(e.contrato) === t) || String(e.serie ?? "").toUpperCase().includes(t));
    return achados.slice(0, 20).map(linha);
};

/** Histórico diário (puro, para teste): ordena por data e troca -99,99 por null. */
export const normalizarHistorico = (resposta) => {
    const lista = Array.isArray(resposta?.data?.history) ? resposta.data.history : Array.isArray(resposta?.history) ? resposta.history : [];
    return lista
        .map((h) => {
            const quando = lerDataOlt(texto(h, ["collected_at", "date"]));
            const n = (c) => { const v = numero(h, c); return valida(v) ? v : null; };
            const temp = numero(h, "temperature");
            return quando === null ? null : {
                em: new Date(quando).toISOString(),
                rxOnu: n("device_rx"),
                rxOlt: n("olt_rx"),
                txOnu: numero(h, "device_tx"),
                temperatura: temp !== null && temp > -50 && temp < 150 ? temp : null,
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.em.localeCompare(b.em));
};

const iso = (v) => { const ms = lerDataOlt(v); return ms === null ? null : new Date(ms).toISOString(); };

const cacheHistorico = new Map(); // id -> { ate, valor }
const TTL_HISTORICO_MS = 10 * 60_000;

/** Ficha de uma ONU: dados da lista + histórico de sinal (até 30 dias, diário). */
export const fichaDaOnu = async (idOlt, { dias = 30, dbm } = {}) => {
    const id = String(idOlt ?? "").replace(/\D/g, "").slice(0, 20);
    if (!id) return null;
    const limite = limiteSinal(dbm);
    const { equipamentos } = await listarTodosEquipamentos();
    const e = equipamentos.find((x) => String(x.idOlt) === id);
    if (!e) return null;
    const d = Math.min(Math.max(Number(dias) || 30, 1), 90);
    const chave = `${id}|${d}`;
    let historico = cacheHistorico.get(chave);
    if (!historico || Date.now() > historico.ate) {
        let valor = [];
        let erro = null;
        try {
            valor = normalizarHistorico(await get(`/api/v2/ftth/equipment/${encodeURIComponent(id)}/signal_history?days=${d}`));
        } catch (err) {
            erro = err?.message || "Histórico indisponível.";
        }
        historico = { ate: Date.now() + (erro ? 60_000 : TTL_HISTORICO_MS), valor, erro };
        cacheHistorico.set(chave, historico);
        if (cacheHistorico.size > 300) cacheHistorico.delete(cacheHistorico.keys().next().value);
    }
    const ultimo = historico.valor.at(-1) ?? null;
    return {
        ...linha(e),
        faixa: online(e) ? faixaDoSinal(e.rxOnu, e.rxOlt, limite) : "offline",
        limite,
        limiteAlto: LIMITE_ALTO_DBM,
        noArDesde: iso(e.noArDesde),
        ultimaQueda: iso(e.ultimaQueda),
        txOnu: ultimo?.txOnu ?? null,
        temperatura: ultimo?.temperatura ?? null,
        dias: d,
        historico: historico.valor,
        historicoErro: historico.erro,
    };
};
