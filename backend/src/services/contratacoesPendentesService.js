// Contratações pendentes do site (acessanet.com.br). O site fica na internet e o chat na
// rede local, então o chat é quem consulta: a cada POLL_MS pede o feed ao site com um token
// próprio e repassa por socket para quem está logado (sala "contratacoes").
//
// - contratacoes:resumo -> { conectado, pendentes, itens } sempre que algo muda
// - contratacoes:novo   -> { itens } só quando chega pedido novo (id maior que o já visto)
//
// Pedidos que já estavam pendentes quando o chat subiu entram só no contador, sem aviso.

// Lidos ao iniciar (não no import): o server.js carrega o .env depois que os imports rodam.
const lerConfig = () => ({
    FEED_URL: (process.env.CONTRATACOES_FEED_URL
        || "https://acessanet.com.br/api/integracoes/contratacoes/pendentes").trim(),
    FEED_TOKEN: (process.env.CONTRATACOES_FEED_TOKEN || "").trim(),
    ANDAMENTO_URL: (process.env.CONTRATACOES_ANDAMENTO_URL
        || (process.env.CONTRATACOES_FEED_URL || "https://acessanet.com.br/api/integracoes/contratacoes/pendentes")
            .replace(/\/pendentes\/?$/, "/andamento")).trim(),
    POLL_MS: Math.max(15_000, Number(process.env.CONTRATACOES_POLL_MS || 30_000)),
});
const TIMEOUT_MS = 10_000;

export const SALA_CONTRATACOES = "contratacoes";
const EVENTO_RESUMO = "contratacoes:resumo";
const EVENTO_NOVO = "contratacoes:novo";
const EVENTO_MUDANCA = "contratacoes:mudanca";
const EVENTO_PARADO = "contratacoes:parado";

const texto = (valor, limite = 80) => String(valor || "").trim().slice(0, limite);

export function normalizarFeed(payload = {}) {
    const itens = (Array.isArray(payload.items) ? payload.items : [])
        .map((item) => ({
            id: Number(item?.id),
            protocolo: texto(item?.protocol, 40),
            cliente: texto(item?.customerName),
            plano: texto(item?.planName),
            cidade: texto(item?.city, 60),
            criadoEm: texto(item?.createdAt, 40),
        }))
        .filter((item) => Number.isInteger(item.id) && item.id > 0)
        .sort((a, b) => b.id - a.id);
    const pendentes = Number.isInteger(Number(payload.pendingCount)) ? Number(payload.pendingCount) : itens.length;
    return { pendentes: Math.max(0, pendentes), itens };
}

const STATUS_ANDAMENTO = new Set(["em_analise", "em_atendimento", "agendado", "sem_cobertura", "contratado", "cancelado"]);

/** Pedidos que já saíram de "novo" (aba Contratações: em atendimento, cancelados com motivo, encerrados). */
export function normalizarAndamento(payload = {}) {
    return (Array.isArray(payload.items) ? payload.items : [])
        .map((item) => ({
            id: Number(item?.id),
            protocolo: texto(item?.protocol, 40),
            cliente: texto(item?.customerName),
            plano: texto(item?.planName),
            cidade: texto(item?.city, 60),
            criadoEm: texto(item?.createdAt, 40),
            atualizadoEm: texto(item?.updatedAt, 40),
            status: texto(item?.status, 30),
            responsavel: texto(item?.assignedAdminName, 80) || null,
            motivo: texto(item?.cancelReason, 500) || null,
        }))
        .filter((item) => Number.isInteger(item.id) && item.id > 0 && STATUS_ANDAMENTO.has(item.status))
        .sort((a, b) => (b.atualizadoEm || "").localeCompare(a.atualizadoEm || "") || b.id - a.id)
        .slice(0, 150);
}

/** Pedidos cuja situação mudou desde a leitura anterior; `anteriores` null = primeira leitura (nada é "mudança"). */
export function selecionarMudancas(andamento, anteriores) {
    if (!anteriores) return [];
    return andamento
        .filter((i) => anteriores.has(i.id) ? anteriores.get(i.id) !== i.status : false)
        .map((i) => ({ ...i, anterior: anteriores.get(i.id) }));
}

/** Pedidos "novos" parados há `limiteMin` minutos ou mais e ainda não avisados. */
export function selecionarParados(itens, jaAvisados, agora = Date.now(), limiteMin = 120) {
    return itens.filter((i) => {
        const t = Date.parse(i.criadoEm);
        return Number.isFinite(t) && agora - t >= limiteMin * 60_000 && !jaAvisados.has(i.id);
    });
}

/** Pedidos mais novos que o último id visto; `ultimoVisto` null = primeira leitura (nada é "novo"). */
export function selecionarNovos(itens, ultimoVisto) {
    if (ultimoVisto === null) return [];
    return itens.filter((item) => item.id > ultimoVisto);
}

let estado = { conectado: false, pendentes: 0, itens: [], andamento: [], atualizadoEm: null };

export function obterResumoContratacoes() {
    return { ...estado };
}

export function iniciarContratacoesPendentes(io, { buscar = fetch } = {}) {
    const { FEED_URL, FEED_TOKEN, ANDAMENTO_URL, POLL_MS } = lerConfig();
    if (!FEED_TOKEN) {
        console.warn("Contratações: CONTRATACOES_FEED_TOKEN não configurado; aviso de contratações desligado.");
        return () => {};
    }

    let ultimoVisto = null;
    let statusVistos = null; // id -> status; null até a primeira leitura (sem aviso do que já existia)
    let paradosAvisados = null;
    let assinatura = "";
    let parado = false;
    let timer;

    const publicar = () => {
        const { atualizadoEm: _ignorado, ...semRelogio } = estado;
        const nova = JSON.stringify(semRelogio);
        if (nova === assinatura) return;
        assinatura = nova;
        io.to(SALA_CONTRATACOES).emit(EVENTO_RESUMO, obterResumoContratacoes());
    };

    const consultar = async () => {
        try {
            const resposta = await buscar(FEED_URL, {
                headers: { Authorization: `Bearer ${FEED_TOKEN}`, Accept: "application/json" },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
            const { pendentes, itens } = normalizarFeed(await resposta.json());

            const novos = selecionarNovos(itens, ultimoVisto);
            const maiorId = itens.reduce((max, item) => Math.max(max, item.id), 0);
            ultimoVisto = Math.max(ultimoVisto ?? 0, maiorId);

            // Em andamento é complementar: se o site ainda não tem o endereço (ou falhar), mantém o que já tinha.
            let andamento = estado.andamento;
            try {
                const r2 = await buscar(ANDAMENTO_URL, {
                    headers: { Authorization: `Bearer ${FEED_TOKEN}`, Accept: "application/json" },
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                });
                if (r2.ok) andamento = normalizarAndamento(await r2.json());
            } catch { /* mantém o anterior */ }

            const mudancas = selecionarMudancas(andamento, statusVistos);
            statusVistos = new Map([...itens.map((i) => [i.id, "novo"]), ...andamento.map((i) => [i.id, i.status])]);
            // Pedidos que (re)aparecem como "novo" saem da lista de avisados; o que já estava parado ao subir o chat não avisa.
            const parados = selecionarParados(itens, paradosAvisados ?? new Set(itens.map((i) => i.id)));
            paradosAvisados = new Set([...(paradosAvisados ?? []), ...parados.map((i) => i.id), ...(paradosAvisados ? [] : itens.map((i) => i.id))]);
            for (const id of [...paradosAvisados]) if (!itens.some((i) => i.id === id)) paradosAvisados.delete(id);

            estado = { conectado: true, pendentes, itens, andamento, atualizadoEm: new Date().toISOString() };
            publicar();
            if (novos.length) io.to(SALA_CONTRATACOES).emit(EVENTO_NOVO, { itens: novos });
            if (mudancas.length) io.to(SALA_CONTRATACOES).emit(EVENTO_MUDANCA, { itens: mudancas });
            if (parados.length) io.to(SALA_CONTRATACOES).emit(EVENTO_PARADO, { itens: parados });
        } catch (err) {
            if (estado.conectado) console.error("Contratações: site indisponível:", err.message);
            estado = { ...estado, conectado: false };
            publicar();
        }
    };

    const ciclo = async () => {
        await consultar();
        if (!parado) timer = setTimeout(ciclo, POLL_MS);
    };
    ciclo();

    return () => {
        parado = true;
        clearTimeout(timer);
    };
}
