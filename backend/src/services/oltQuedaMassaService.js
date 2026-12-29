// Queda em massa por CAIXA (CTO) ou BAIRRO: várias ONUs da mesma área caindo juntas.
// A OLT Cloud só avisa queda de PON inteira; aqui olhamos quem caiu (sem energia ou LOSS) e agrupamos
// pela localização do cadastro (endereco_ll do SGP, já guardada para o Mapa) e pela CTO mais próxima.
// Puro onde dá (para teste): o monitor da OLT (oltCloudService) entrega a lista de afetados a cada ciclo.
import { lerDataOlt } from "./oltInsightsService.js";
import { coordenadasGuardadas, ctosGuardadasAgora } from "./oltMapaService.js";

export const REGRAS = {
    janelaMs: 20 * 60_000, // "juntas" = dentro de 20 minutos
    recenteMs: 6 * 3600_000, // só abre queda nova com quedas das últimas 6 h
    folgaMs: 5 * 60_000, // quem caiu logo antes da janela também conta
    minCto: 3, // clientes da mesma caixa
    minBairro: 6, // clientes do mesmo bairro (calibrado em 23/12: falta de luz no Portal da Estação = 6 de 11 no mesmo segundo)
    fracaoMinBairro: 0.15, // e pelo menos 15% dos clientes do bairro
    raioCtoM: 150, // CTO mais próxima até 150 m
    fimFracao: 0.2, // normaliza quando sobram menos de 20% do pico...
    fimMinimo: 2, // ...ou menos de 2 clientes
};

const RAD = Math.PI / 180;
export const distanciaM = (a, b) => {
    const dLat = (b[0] - a[0]) * RAD, dLng = (b[1] - a[1]) * RAD;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(x));
};

export const slug = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * Índice contrato -> { lat, lng, bairro, cto } e totais por bairro e por CTO. Puro.
 * coords: Map contrato -> [lat|null, lng|null, bairro, lidoEm]; ctos: [[lat, lng, portas, ocupadas, nome, projetada]];
 * ligacoes: [[índice da CTO, contrato]] (registradas na OLT Cloud: valem mais que a proximidade).
 */
export const montarIndice = (coords, ctos = [], ligacoes = [], raioM = REGRAS.raioCtoM) => {
    const grade = new Map(); // célula de ~0,002° (~220 m) -> índices de CTO
    const cel = (lat, lng) => `${Math.floor(lat / 0.002)}|${Math.floor(lng / 0.002)}`;
    ctos.forEach((c, i) => {
        if (!Number.isFinite(c?.[0]) || !Number.isFinite(c?.[1]) || c[5]) return; // CTO só projetada não conta
        const k = cel(c[0], c[1]);
        if (!grade.has(k)) grade.set(k, []);
        grade.get(k).push(i);
    });
    const registrada = new Map(ligacoes.map(([i, k]) => [String(k), i]));
    const maisProxima = (lat, lng) => {
        const bLat = Math.floor(lat / 0.002), bLng = Math.floor(lng / 0.002);
        let melhor = -1, dist = Infinity;
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
            for (const i of grade.get(`${bLat + a}|${bLng + b}`) ?? []) {
                const d = distanciaM([lat, lng], ctos[i]);
                if (d < dist) { dist = d; melhor = i; }
            }
        }
        return dist <= raioM ? melhor : -1;
    };
    // Chave estável da CTO = posição (o nome se repete, ex.: "0_0", e a ordem da lista pode mudar).
    const chaveCto = (i) => `${Math.round(ctos[i][0] * 1e4)}_${Math.round(ctos[i][1] * 1e4)}`;
    const infoCto = new Map();
    const porContrato = new Map();
    const totalBairro = new Map(), totalCto = new Map();
    for (const [contrato, v] of coords) {
        if (!Array.isArray(v)) continue;
        const lat = v[0], lng = v[1];
        const temLocal = Number.isFinite(lat) && Number.isFinite(lng);
        const bairro = String(v[2] ?? "").trim();
        const i = registrada.get(String(contrato)) ?? (temLocal ? maisProxima(lat, lng) : -1);
        const cto = i >= 0 && ctos[i] ? chaveCto(i) : "";
        if (cto && !infoCto.has(cto)) infoCto.set(cto, [ctos[i][0], ctos[i][1], String(ctos[i][4] ?? "").trim()]);
        porContrato.set(String(contrato), { lat: temLocal ? lat : null, lng: temLocal ? lng : null, bairro, cto });
        if (bairro) totalBairro.set(slug(bairro), (totalBairro.get(slug(bairro)) ?? 0) + 1);
        if (cto) totalCto.set(cto, (totalCto.get(cto) ?? 0) + 1);
    }
    return { porContrato, totalBairro, totalCto, infoCto };
};

/** Afetados da OLT Cloud (brutos) -> um por contrato: { contrato, estado, quedaEm(ms) }. Puro. */
export const afetadosPorContrato = (brutos) => {
    const mapa = new Map();
    for (const e of brutos ?? []) {
        const contrato = String(e?.external_client_contract_id ?? e?.contrato ?? "").trim();
        if (!/^\d+$/.test(contrato)) continue;
        const estado = /energia/i.test(String(e?.status ?? "")) ? "semEnergia" : "loss";
        const quedaEm = lerDataOlt(e?.last_disconnection ?? e?.ultimaQueda);
        const pon = [e?.olt_name ?? e?.olt ?? "", e?.slot ?? "", e?.pon ?? ""].join("|");
        const atual = mapa.get(contrato);
        // Contrato com mais de uma ONU: fica a queda mais recente.
        if (!atual || (quedaEm ?? 0) > (atual.quedaEm ?? 0)) mapa.set(contrato, { contrato, estado, quedaEm, pon });
    }
    return mapa;
};

/** A maior "rajada" de quedas dentro da janela. Devolve o início da rajada e quantos caíram nela. Puro. */
export const maiorRajada = (tempos, janelaMs) => {
    const t = tempos.filter(Number.isFinite).sort((a, b) => a - b);
    let melhor = { n: 0, inicio: null }, j = 0;
    for (let i = 0; i < t.length; i++) {
        while (t[i] - t[j] > janelaMs) j++;
        if (i - j + 1 > melhor.n) melhor = { n: i - j + 1, inicio: t[j] };
    }
    return melhor;
};

const mediana = (v) => { const o = [...v].sort((a, b) => a - b); return o[Math.floor(o.length / 2)]; };
const nomeCto = (indice, chave) => indice.infoCto.get(chave)?.[2] || "sem nome";

/**
 * Um ciclo do detector. Puro: recebe o estado anterior (Map id -> queda) e devolve o novo, mais o que surgiu e o que normalizou.
 * Bairro tem preferência; caixa só conta com quem não está numa queda de bairro.
 */
export const detectarQuedas = ({ afetados, indice, ativas = new Map(), agora = Date.now(), regras = REGRAS }) => {
    const novas = [], normalizadas = [];
    const resultado = new Map();
    const usados = new Set();
    const local = (c) => indice.porContrato.get(c);

    // 1) quedas que já estavam abertas: continuam com quem ainda está fora (mais quem caiu depois do início, na mesma área)
    for (const [id, q] of ativas) {
        const membros = new Set();
        for (const [c, a] of afetados) {
            const l = local(c);
            if (!l) continue;
            const mesmaArea = q.tipo === "bairro" ? slug(l.bairro) === q.chave : l.cto === q.chave;
            if (!mesmaArea || usados.has(c)) continue;
            if (q.membros.has(c) || (a.quedaEm ?? 0) >= q.inicioMs - regras.folgaMs) membros.add(c);
        }
        const pico = Math.max(q.pico, membros.size);
        if (membros.size < Math.max(regras.fimMinimo, Math.ceil(pico * regras.fimFracao))) {
            normalizadas.push({ ...q, pico, fimMs: agora });
            continue;
        }
        membros.forEach((c) => usados.add(c));
        resultado.set(id, { ...q, membros, pico });
    }

    // 2) quedas novas: agrupa quem caiu recentemente e procura a rajada
    const abrir = (tipo, chaveDe, minimo, totalDe) => {
        const grupos = new Map();
        for (const [c, a] of afetados) {
            if (usados.has(c) || !Number.isFinite(a.quedaEm) || agora - a.quedaEm > regras.recenteMs) continue;
            const l = local(c);
            const chave = l ? chaveDe(l) : "";
            if (!chave) continue;
            if (!grupos.has(chave)) grupos.set(chave, []);
            grupos.get(chave).push(c);
        }
        for (const [chave, lista] of grupos) {
            const id = `${tipo}:${chave}`;
            if (resultado.has(id)) continue;
            const rajada = maiorRajada(lista.map((c) => afetados.get(c).quedaEm), regras.janelaMs);
            if (rajada.n < minimo) continue;
            const total = totalDe(chave);
            if (tipo === "bairro" && total && rajada.n / total < regras.fracaoMinBairro) continue;
            const membros = new Set(lista.filter((c) => afetados.get(c).quedaEm >= rajada.inicio - regras.folgaMs));
            membros.forEach((c) => usados.add(c));
            const q = { id, tipo, chave, inicioMs: rajada.inicio, membros, pico: membros.size };
            resultado.set(id, q);
            novas.push(q);
        }
    };
    abrir("bairro", (l) => slug(l.bairro), regras.minBairro, (k) => indice.totalBairro.get(k) ?? 0);
    abrir("cto", (l) => l.cto, regras.minCto, (k) => indice.totalCto.get(k) ?? 0);

    return { ativas: resultado, novas: novas.map((q) => q.id), normalizadas };
};

/** O que vai para o Workspace: área, números e pontos no mapa (sem nome, endereço ou telefone). Puro. */
export const descreverQueda = (q, { afetados, indice }) => {
    let semEnergia = 0, loss = 0;
    const pontos = [];
    const bairros = new Map(), pons = new Map();
    for (const c of q.membros) {
        const a = afetados.get(c), l = indice.porContrato.get(c);
        if (a?.estado === "semEnergia") semEnergia += 1; else loss += 1;
        if (a?.pon) pons.set(a.pon, (pons.get(a.pon) ?? 0) + 1);
        if (l?.bairro) bairros.set(l.bairro, (bairros.get(l.bairro) ?? 0) + 1);
        if (l && l.lat !== null) pontos.push([l.lat, l.lng, a?.estado === "semEnergia" ? 1 : 0, c]);
    }
    const maisComum = (m) => [...m.entries()].sort((x, y) => y[1] - x[1])[0];
    const bairro = maisComum(bairros)?.[0] ?? "";
    const cto = q.tipo === "cto" ? indice.infoCto.get(q.chave) ?? null : null;
    const total = (q.tipo === "bairro" ? indice.totalBairro : indice.totalCto).get(q.chave) ?? null;
    const [ponTop, ponN] = maisComum(pons) ?? [];
    const [olt, slot, pon] = String(ponTop ?? "").split("|");
    const lats = pontos.map((p) => p[0]), lngs = pontos.map((p) => p[1]);
    return {
        id: q.id,
        tipo: q.tipo,
        nome: q.tipo === "bairro" ? bairro || q.chave : `CTO ${nomeCto(indice, q.chave)}${bairro ? ` · ${bairro}` : ""}`,
        bairro,
        inicio: new Date(q.inicioMs).toISOString(),
        afetados: q.membros.size,
        pico: q.pico,
        total: total && total >= q.membros.size ? total : null,
        semEnergia,
        loss,
        // Leitura rápida: quase todos sem energia = falta de luz na área; LOSS = fibra.
        leitura: semEnergia >= 0.7 * q.membros.size ? "energia" : loss >= 0.7 * q.membros.size ? "fibra" : "misto",
        pon: ponTop && ponN >= 0.7 * q.membros.size ? { olt, slotPon: [slot, pon].filter(Boolean).join("/") } : null,
        cto: cto ? [cto[0], cto[1], cto[2]] : null,
        // Mediana (não média): um cadastro com coordenada errada não arrasta o centro para longe.
        centro: pontos.length ? [mediana(lats), mediana(lngs)] : cto ? [cto[0], cto[1]] : null,
        pontos,
    };
};

// ---------------------------------------------------------------------------------------------
// Execução: o monitor da OLT chama `processarAfetados` a cada ciclo (30 s). Guarda as quedas abertas,
// avisa quem acompanha a rede (Workspace) e manda ao site os contratos afetados (cartão "instabilidade
// na sua região" da Central e do app). O site só recebe número de contrato.
// ---------------------------------------------------------------------------------------------

const INDICE_VALIDADE_MS = 30 * 60_000;
const SITE_REENVIO_MS = 4 * 60_000; // o site esquece a queda se ficar 10 min sem notícia
const SITE_TIMEOUT_MS = 15_000;

let indiceAtual = null, indiceEm = 0;
let abertas = new Map();
let ultimaDescricao = [];
let primeiroCiclo = true;
let ultimoEnvioSite = { corpo: "", em: 0 };
let ultimoErroSite = 0;

const obterIndice = (agora) => {
    if (!indiceAtual || agora - indiceEm > INDICE_VALIDADE_MS) {
        const { ctos, ligacoes } = ctosGuardadasAgora();
        indiceAtual = montarIndice(coordenadasGuardadas(), ctos, ligacoes);
        indiceEm = agora;
    }
    return indiceAtual;
};

/** Quedas abertas agora, já descritas (para a tela e para quem entra depois). */
export const quedasMassaAtivas = () => ultimaDescricao;

/** Queda aberta que inclui o contrato (`membro`) ou, sem isso, uma na mesma caixa ou no mesmo bairro (`area`). */
export const quedasDoContrato = (contrato, bairro = "") => {
    const id = String(contrato ?? ""), l = indiceAtual?.porContrato.get(id);
    const bairroSlug = slug(l?.bairro || bairro);
    let membro = null, area = null;
    for (const q of abertas.values()) {
        const d = ultimaDescricao.find((x) => x.id === q.id);
        if (!d) continue;
        if (q.membros.has(id)) membro ??= d;
        else if (q.tipo === "bairro" ? bairroSlug && q.chave === bairroSlug : l?.cto && q.chave === l.cto) area ??= d;
    }
    return { membro, area };
};

export const configSiteQuedas = (env = process.env) => {
    const token = String(env.MARKETING_FEED_TOKEN || "").trim();
    let url = String(env.REDE_QUEDAS_URL || "").trim();
    if (!url) {
        try { url = `${new URL(String(env.CONTRATACOES_FEED_URL || "")).origin}/api/integracoes/rede/quedas`; } catch { url = ""; }
    }
    return { url, token };
};

/** Corpo enviado ao site: só id, tipo, início e números de contrato. Puro. */
export const corpoParaSite = (abertasMap) => ({
    quedas: [...abertasMap.values()].slice(0, 50).map((q) => ({
        id: q.id.slice(0, 120),
        tipo: q.tipo,
        inicio: new Date(q.inicioMs).toISOString(),
        contratos: [...q.membros].slice(0, 3000),
    })),
});

const enviarAoSite = async ({ forcar = false, buscar = fetch } = {}) => {
    const { url, token } = configSiteQuedas();
    if (!url || !token) return;
    const corpo = JSON.stringify(corpoParaSite(abertas));
    const agora = Date.now();
    // Nada aberto e o site já sabe: não incomoda. Mudou: manda na hora. Igual: reenvia de tempos em tempos (mantém o aviso valendo).
    if (!forcar && corpo === ultimoEnvioSite.corpo && agora - ultimoEnvioSite.em < SITE_REENVIO_MS) return;
    if (!forcar && corpo === ultimoEnvioSite.corpo && abertas.size === 0) return;
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), SITE_TIMEOUT_MS);
    try {
        const r = await buscar(url, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: corpo, signal: controle.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        ultimoEnvioSite = { corpo, em: agora };
    } catch (erro) {
        if (agora - ultimoErroSite > 10 * 60_000) {
            ultimoErroSite = agora;
            console.warn("[OLT] Quedas em massa: o site não recebeu a lista:", erro?.message);
        }
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Um ciclo: atualiza as quedas abertas com a lista de afetados da OLT Cloud.
 * aoSurgir(descricao) / aoNormalizar({ id, tipo, nome, pico, duracaoMs }) / aoMudar(lista) avisam o Workspace.
 * enviarSite=false no chat de teste (não mexe no site de verdade).
 */
export const processarAfetados = (brutos, { aoSurgir, aoNormalizar, aoMudar, enviarSite = true, agora = Date.now() } = {}) => {
    const indice = obterIndice(agora);
    if (!indice.porContrato.size) return; // coordenadas ainda não carregadas (o Mapa preenche): sem área, sem queda
    const afetados = afetadosPorContrato(brutos);
    const r = detectarQuedas({ afetados, indice, ativas: abertas, agora });
    abertas = r.ativas;
    const antes = JSON.stringify(ultimaDescricao.map((q) => [q.id, q.afetados]));
    ultimaDescricao = [...abertas.values()].map((q) => descreverQueda(q, { afetados, indice })).sort((a, b) => b.afetados - a.afetados);
    // Primeiro ciclo depois de ligar: o que já estava caído não é "novo" (não dispara aviso), mas vai para a tela e para o site.
    if (!primeiroCiclo) {
        for (const id of r.novas) { const d = ultimaDescricao.find((q) => q.id === id); if (d) aoSurgir?.(d); }
        for (const q of r.normalizadas) {
            const d = descreverQueda({ ...q, membros: new Set() }, { afetados, indice });
            aoNormalizar?.({ id: q.id, tipo: q.tipo, nome: d.nome, pico: q.pico, inicio: new Date(q.inicioMs).toISOString(), duracaoMs: Math.max(0, q.fimMs - q.inicioMs) });
        }
    }
    primeiroCiclo = false;
    if (JSON.stringify(ultimaDescricao.map((q) => [q.id, q.afetados])) !== antes) aoMudar?.(ultimaDescricao);
    if (enviarSite) void enviarAoSite();
};

/** Só para testes. */
export const _reiniciarQuedasMassa = () => {
    indiceAtual = null; indiceEm = 0; abertas = new Map(); ultimaDescricao = []; primeiroCiclo = true; ultimoEnvioSite = { corpo: "", em: 0 };
};
export const _enviarAoSite = enviarAoSite;
