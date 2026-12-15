// Mapa da rede: cada cliente (contrato) no mapa, colorido pelo sinal da ONU, mais as CTOs e as quedas ativas.
// SOMENTE LEITURA na OLT Cloud e no SGP. A localização vem do cadastro do SGP (endereco_ll) e fica guardada em
// disco (cache/, fora do git): endereço quase não muda, e ler os ~4.400 contratos leva ~15 min na primeira vez.
// O mapa devolve contrato, ONU e sinal (como as outras abas da Rede); nunca nome, endereço escrito, telefone ou login.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { consultarContratosUra } from "./sgpCustomerService.js";
import { listarIncidentesAtivos, equipamentosDaPonEmCache, equipamentoAfetado } from "./oltCloudService.js";
import { limiteSinal, listarTodosEquipamentos } from "./oltInsightsService.js";
import { faixaDoSinal } from "./oltSaudeService.js";
import { bairroBonito, estadoDoEquipamento, lerCoordenada, listarCtos } from "./oltBairrosService.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ARQUIVO = process.env.OLT_MAPA_CACHE || path.resolve(AQUI, "../../cache/mapa-coordenadas.json");
const DIA_S = 86400;
const VALIDADE_S = 14 * DIA_S; // relê o endereço a cada 2 semanas (mudança de endereço)
const VALIDADE_SEM_COORD_S = 2 * DIA_S; // cadastro sem coordenada: tenta de novo em 2 dias
const SIMULTANEAS = 4; // gentil com o SGP

/** Estados no mapa. Online usa a faixa do sinal; fora do ar separa energia de LOSS. */
export const ESTADOS = ["bom", "baixo", "critico", "alto", "sem_leitura", "semEnergia", "loss"];

// ---- coordenadas (cache em disco) ----
let coords = null; // contrato -> [lat|null, lng|null, bairro, lidoEmSegundos]
let lidoDoDisco = 0; // mtime do arquivo na última leitura
const agoraS = () => Math.floor(Date.now() / 1000);

/** Lê o arquivo e junta ao que já está na memória (fica a leitura mais nova). Outro processo (chat de teste) pode ter gravado. */
const carregar = () => {
    coords ??= new Map();
    let mtime = 0;
    try { mtime = fs.statSync(ARQUIVO).mtimeMs; } catch { return coords; }
    if (mtime <= lidoDoDisco) return coords;
    lidoDoDisco = mtime;
    try {
        const bruto = JSON.parse(fs.readFileSync(ARQUIVO, "utf8"));
        for (const [c, v] of Object.entries(bruto)) {
            if (!Array.isArray(v) || v.length !== 4) continue;
            const atual = coords.get(c);
            if (!atual || v[3] > atual[3]) coords.set(c, v);
        }
    } catch {
        // arquivo corrompido ou no meio de uma gravação: fica o que já está na memória
    }
    return coords;
};

const salvar = () => {
    try {
        fs.mkdirSync(path.dirname(ARQUIVO), { recursive: true, mode: 0o700 });
        const tmp = `${ARQUIVO}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(carregar())), { mode: 0o600 });
        fs.renameSync(tmp, ARQUIVO);
        try { lidoDoDisco = fs.statSync(ARQUIVO).mtimeMs; } catch { /* sem problema */ }
    } catch (erro) {
        console.warn("[OLT mapa] Não foi possível salvar as coordenadas:", erro?.message);
    }
};

/** Contratos que precisam (re)leitura no SGP: novos primeiro, depois os vencidos. Puro, para teste. */
export const contratosParaLer = (contratos, cache, agora = agoraS()) => {
    const novos = [], vencidos = [];
    for (const c of contratos) {
        const v = cache.get(c);
        if (!v) novos.push(c);
        else if (agora - v[3] > (v[0] === null ? VALIDADE_SEM_COORD_S : VALIDADE_S)) vencidos.push(c);
    }
    return [...novos, ...vencidos];
};

const progresso = { rodando: false, feitos: 0, total: 0, falhas: 0 };

const lerDoSgp = async (contrato, consultar) => {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), 8000);
    try {
        const lista = await consultar({ contrato }, { signal: controle.signal });
        const c = (Array.isArray(lista) ? lista : []).find((x) => String(x?.contratoId ?? x?.contrato ?? "") === contrato) ?? lista?.[0];
        const ll = lerCoordenada(c?.endereco_ll);
        return [ll?.[0] ?? null, ll?.[1] ?? null, bairroBonito(c?.endereco_bairro) || "", agoraS()];
    } finally {
        clearTimeout(timer);
    }
};

/** Lê no SGP, em segundo plano, a localização dos contratos que faltam. Só uma leitura por vez. */
export const preencherCoordenadas = (contratos, { consultar = consultarContratosUra } = {}) => {
    if (progresso.rodando) return progresso;
    const fila = contratosParaLer(contratos, carregar());
    if (!fila.length) return progresso;
    Object.assign(progresso, { rodando: true, feitos: 0, total: fila.length, falhas: 0 });
    (async () => {
        let i = 0, desdeSalvar = 0;
        const trabalhar = async () => {
            while (i < fila.length) {
                const c = fila[i++];
                // Outro processo pode ter lido esse contrato enquanto isso: não pergunta de novo ao SGP.
                if (!contratosParaLer([c], carregar()).length) { progresso.feitos += 1; continue; }
                try {
                    coords.set(c, await lerDoSgp(c, consultar));
                    desdeSalvar += 1;
                } catch {
                    progresso.falhas += 1; // SGP lento/fora: tenta na próxima vez
                }
                progresso.feitos += 1;
                if (desdeSalvar >= 200) { desdeSalvar = 0; salvar(); }
            }
        };
        await Promise.all(Array.from({ length: SIMULTANEAS }, trabalhar));
        salvar();
    })()
        .catch((erro) => console.warn("[OLT mapa] Falha ao ler coordenadas:", erro?.message))
        .finally(() => { progresso.rodando = false; });
    return progresso;
};

// ---- CTOs: mudam pouco; guardadas em disco e nunca seguram o mapa (a lista leva ~10 s na OLT Cloud) ----
const ARQUIVO_CTOS = path.join(path.dirname(ARQUIVO), "olt-ctos.json");
let ctosGuardadas = null;
let lendoCtos = false;
const ctosSemEsperar = () => {
    if (!ctosGuardadas) {
        try { ctosGuardadas = JSON.parse(fs.readFileSync(ARQUIVO_CTOS, "utf8")); } catch { ctosGuardadas = []; }
    }
    if (!lendoCtos) {
        lendoCtos = true;
        listarCtos() // cache de 1 h em memória: só vai à OLT Cloud quando venceu
            .then((lista) => {
                const novas = lista.map((c) => [c.lat, c.lng, c.portas]);
                if (novas.length && JSON.stringify(novas) !== JSON.stringify(ctosGuardadas)) {
                    ctosGuardadas = novas;
                    try { fs.writeFileSync(ARQUIVO_CTOS, JSON.stringify(novas), { mode: 0o600 }); } catch { /* fica só na memória */ }
                }
            })
            .catch(() => undefined)
            .finally(() => { lendoCtos = false; });
    }
    return ctosGuardadas;
};

// ---- mapa ----
const temContrato = (c) => /^\d+$/.test(c);
const PESO = { critico: 6, loss: 5, semEnergia: 4, baixo: 3, alto: 2, sem_leitura: 1, bom: 0 };

/** Estado de um equipamento no mapa. Puro, para teste. */
export const estadoNoMapa = (e, dbm) =>
    String(e?.status ?? "").trim().toLowerCase() === "online" ? faixaDoSinal(e.rxOnu, e.rxOlt, dbm) : estadoDoEquipamento(e.status);

/**
 * Um ponto por contrato (o pior equipamento, se tiver mais de um). Puro, para teste.
 * Ponto = [lat, lng, índice do estado em ESTADOS, contrato, idOlt da ONU, RX da ONU ou null].
 */
export const montarPontos = (equipamentos, cache, dbm) => {
    const porContrato = new Map();
    for (const e of equipamentos) {
        const c = String(e.contrato ?? "").trim();
        if (!temContrato(c)) continue;
        const estado = estadoNoMapa(e, dbm);
        const atual = porContrato.get(c);
        if (!atual || PESO[estado] > PESO[atual.estado]) porContrato.set(c, { e, estado });
    }
    const pontos = [];
    const contagem = Object.fromEntries(ESTADOS.map((s) => [s, 0]));
    let semLocal = 0;
    for (const [c, { e, estado }] of porContrato) {
        contagem[estado] += 1;
        const v = cache.get(c);
        if (!v || v[0] === null) { semLocal += 1; continue; }
        // Fora do ar, a leitura que a OLT guarda é a antiga: não mostra.
        const online = estado !== "semEnergia" && estado !== "loss";
        const rx = online && Number.isFinite(e.rxOnu) && e.rxOnu > -90 && e.rxOnu < 0 ? Math.round(e.rxOnu * 10) / 10 : null;
        pontos.push([v[0], v[1], ESTADOS.indexOf(estado), c, String(e.idOlt ?? ""), rx]);
    }
    return { pontos, contagem, clientes: porContrato.size, semLocal };
};

export const obterMapaRede = async ({ dbm } = {}) => {
    const limite = limiteSinal(dbm);
    const { lidoEm, equipamentos } = await listarTodosEquipamentos();
    const contratos = [...new Set(equipamentos.map((e) => String(e.contrato ?? "").trim()).filter(temContrato))];
    preencherCoordenadas(contratos);
    const ctos = ctosSemEsperar();
    return {
        atualizadoEm: lidoEm,
        limite,
        estados: ESTADOS,
        ...montarPontos(equipamentos, carregar(), limite),
        ctos,
        localizacao: { ...progresso, conhecidos: carregar().size },
    };
};

// ---- quedas ao vivo (incidentes ativos), leve para atualizar a cada 30 s ----
const MAX_INCIDENTES = 40;

export const obterQuedasAoVivo = async () => {
    const { atualizadoEm, incidentes } = await listarIncidentesAtivos();
    const cache = carregar();
    const alvo = incidentes.filter((i) => String(i.tipo).startsWith("pon_") && i.oltId && (i.slotPon || i.pon || i.ponId)).slice(0, MAX_INCIDENTES);
    // A OLT Cloud abre vários alertas para a mesma PON (pon_down, pon_loss...): no mapa vira uma queda só.
    const porPon = new Map();
    for (const i of alvo) {
        const k = `${i.oltId}|${i.slotPon || i.pon || i.ponId}`;
        if (!porPon.has(k)) porPon.set(k, i);
    }
    const quedas = [];
    for (const i of porPon.values()) {
        let equipamentos = [];
        try { equipamentos = await equipamentosDaPonEmCache(i); } catch { continue; }
        const vistos = new Set();
        const pontos = [];
        for (const e of equipamentos) {
            const c = String(e.contrato ?? "").trim();
            if (!temContrato(c) || vistos.has(c) || !equipamentoAfetado(e.status)) continue;
            vistos.add(c);
            const v = cache.get(c);
            if (v && v[0] !== null) pontos.push([v[0], v[1], estadoDoEquipamento(e.status) === "semEnergia" ? 1 : 0, c]);
        }
        quedas.push({ id: i.id, tipo: i.tipo, olt: i.olt, slotPon: i.slotPon || i.pon, inicio: i.inicio, afetados: vistos.size, pontos });
    }
    return { atualizadoEm, quedas };
};
