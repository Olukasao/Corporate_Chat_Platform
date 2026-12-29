// Clientes em atraso e com fatura em aberto, lidos do SGP (SÓ LEITURA: POST /api/ura/titulos/).
// O SGP não filtra por status (status=… dá 400; outros nomes são ignorados), então lemos todas as faturas
// de uma janela de vencimento e ficamos só com as "aberto". Cada página (250) leva ~5 s: o resultado
// fica guardado e é refeito em segundo plano quando passa da validade (ninguém espera o SGP a cada clique).

const POR_PAGINA = 250;
const FUSO = "America/Sao_Paulo";

export class ErroInadimplencia extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const numeroEnv = (nome, padrao, min, max) => {
    const n = Number(process.env[nome]);
    return Number.isFinite(n) && n >= min && n <= max ? n : padrao;
};

/** AAAA-MM-DD no fuso de São Paulo, deslocado em dias. */
export const diaSP = (agora, deslocamentoDias = 0) => {
    const d = new Date(agora.getTime() + deslocamentoDias * 86400000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
};

const diasEntre = (de, ate) => Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86400000);

/** CPF/CNPJ só com o começo e o fim visíveis: dá para conferir com o cliente sem expor o documento inteiro. */
export const mascararDocumento = (doc) => {
    const d = String(doc || "").replace(/\D/g, "");
    if (d.length === 11) return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
    if (d.length === 14) return `${d.slice(0, 2)}.***.***/****-${d.slice(12)}`;
    return d ? "***" : "";
};

const dinheiro = (v) => {
    const n = Number(String(v ?? "").replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/** Junta as faturas em aberto por contrato e separa quem está em atraso de quem só tem fatura a vencer. */
export function agruparPorContrato(titulos, hoje) {
    const porContrato = new Map();
    for (const t of titulos) {
        if (String(t?.status || "").toLowerCase() !== "aberto" || t?.dataCancelamento) continue;
        const venc = String(t.dataVencimento || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) continue;
        const contrato = String(t.clienteContrato ?? "").trim();
        if (!contrato) continue;
        let c = porContrato.get(contrato);
        if (!c) {
            c = { contrato, nome: String(t.clienteNome || "").trim() || "Cliente", documento: mascararDocumento(t.clienteCpfcnpj), faturas: [] };
            porContrato.set(contrato, c);
        }
        const valor = dinheiro(t.valor);
        const corrigido = dinheiro(t.valorCorrigido) || valor;
        c.faturas.push({
            id: t.id,
            vencimento: venc,
            valor,
            valorCorrigido: corrigido,
            vencida: venc < hoje,
            diasAtraso: venc < hoje ? diasEntre(venc, hoje) : 0,
            link: typeof t.link_cobranca === "string" && /^https:\/\//.test(t.link_cobranca) ? t.link_cobranca
                : typeof t.link === "string" && /^https:\/\//.test(t.link) ? t.link : null,
        });
    }

    const clientes = [...porContrato.values()].map((c) => {
        c.faturas.sort((a, b) => a.vencimento.localeCompare(b.vencimento));
        const vencidas = c.faturas.filter((f) => f.vencida);
        const aVencer = c.faturas.filter((f) => !f.vencida);
        return {
            ...c,
            emAtraso: vencidas.length > 0,
            comFaturaAVencer: aVencer.length > 0,
            qtdVencidas: vencidas.length,
            qtdAVencer: aVencer.length,
            totalVencido: Math.round(vencidas.reduce((s, f) => s + f.valorCorrigido, 0) * 100) / 100,
            totalAVencer: Math.round(aVencer.reduce((s, f) => s + f.valor, 0) * 100) / 100,
            diasAtraso: vencidas.length ? vencidas[0].diasAtraso : 0,
            proximoVencimento: aVencer[0]?.vencimento ?? null,
        };
    });
    // Mais atrasado primeiro; quem só tem fatura a vencer, pelo vencimento mais próximo
    clientes.sort((a, b) => (b.diasAtraso - a.diasAtraso) || String(a.proximoVencimento).localeCompare(String(b.proximoVencimento)) || a.nome.localeCompare(b.nome, "pt-BR"));
    return clientes;
}

export function criarServicoInadimplencia({
    fetchImpl = (...a) => fetch(...a),
    agora = () => new Date(),
    config = () => ({
        baseUrl: String(process.env.SGP_URA_BASE_URL || process.env.SGP_BASE_URL || "").replace(/\/+$/, ""),
        username: process.env.SGP_URA_USERNAME || process.env.SGP_USERNAME || "",
        password: process.env.SGP_URA_PASSWORD || process.env.SGP_PASSWORD || "",
        diasAtras: numeroEnv("INADIMPLENCIA_DIAS_ATRAS", 120, 1, 730),
        diasFrente: numeroEnv("INADIMPLENCIA_DIAS_FRENTE", 30, 0, 120),
        validadeMs: numeroEnv("INADIMPLENCIA_VALIDADE_MIN", 60, 1, 1440) * 60000,
        paralelo: numeroEnv("INADIMPLENCIA_PARALELO", 3, 1, 6),
        timeoutMs: numeroEnv("SGP_TIMEOUT_SECONDS", 30, 5, 120) * 1000,
    }),
} = {}) {
    let pronto = null; // último resultado completo
    let andamento = null; // { promessa, lidas, total, iniciadoEm }
    let ultimoErro = null;

    const configurado = () => { const c = config(); return Boolean(c.baseUrl && c.username && c.password); };

    async function pagina(c, de, ate, offset) {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), c.timeoutMs);
        try {
            const res = await fetchImpl(`${c.baseUrl}/api/ura/titulos/`, {
                method: "POST",
                signal: ctrl.signal,
                headers: {
                    Authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString("base64")}`,
                    "Content-Type": "application/x-www-form-urlencoded",
                    Accept: "application/json",
                },
                body: new URLSearchParams({ offset: String(offset), limit: String(POR_PAGINA), data_vencimento_inicio: de, data_vencimento_fim: ate }),
            });
            if (!res.ok) throw new ErroInadimplencia(502, `O SGP respondeu ${res.status} ao listar as faturas.`);
            const j = await res.json();
            return { titulos: Array.isArray(j?.titulos) ? j.titulos : [], total: Number(j?.paginacao?.total) || 0 };
        } finally { clearTimeout(t); }
    }

    async function montar() {
        const c = config();
        const inicio = agora();
        const hoje = diaSP(inicio);
        const de = diaSP(inicio, -c.diasAtras);
        const ate = diaSP(inicio, c.diasFrente);
        const primeira = await pagina(c, de, ate, 0);
        const total = primeira.total;
        andamento.total = total;
        const abertos = primeira.titulos.filter((t) => String(t?.status || "").toLowerCase() === "aberto");
        andamento.lidas = primeira.titulos.length;

        const offsets = [];
        for (let o = POR_PAGINA; o < total; o += POR_PAGINA) offsets.push(o);
        let i = 0;
        const trabalhador = async () => {
            while (i < offsets.length) {
                const o = offsets[i++];
                let p;
                for (let tentativa = 1; ; tentativa++) {
                    try { p = await pagina(c, de, ate, o); break; } catch (e) { if (tentativa >= 3) throw e; }
                }
                for (const t of p.titulos) if (String(t?.status || "").toLowerCase() === "aberto") abertos.push(t);
                andamento.lidas += p.titulos.length;
            }
        };
        await Promise.all(Array.from({ length: Math.min(c.paralelo, offsets.length) }, trabalhador));

        const clientes = agruparPorContrato(abertos, hoje);
        const atraso = clientes.filter((x) => x.emAtraso);
        const aberto = clientes.filter((x) => x.comFaturaAVencer);
        return {
            geradoEm: agora().toISOString(),
            demorouSegundos: Math.round((agora() - inicio) / 1000),
            periodo: { de, ate, hoje },
            faturasLidas: andamento.lidas,
            totais: {
                emAtraso: atraso.length,
                emAtrasoEAVencer: atraso.filter((x) => x.comFaturaAVencer).length,
                soAVencer: aberto.filter((x) => !x.emAtraso).length,
                valorVencido: Math.round(atraso.reduce((s, x) => s + x.totalVencido, 0) * 100) / 100,
                valorAVencer: Math.round(aberto.reduce((s, x) => s + x.totalAVencer, 0) * 100) / 100,
            },
            clientes,
        };
    }

    function atualizar() {
        if (andamento) return andamento.promessa;
        if (!configurado()) throw new ErroInadimplencia(503, "A integração com o SGP não está configurada neste servidor.");
        andamento = { lidas: 0, total: 0, iniciadoEm: agora().toISOString(), promessa: null };
        andamento.promessa = montar()
            .then((r) => { pronto = r; ultimoErro = null; console.log(`[inadimplencia] ${r.totais.emAtraso} em atraso, ${r.totais.soAVencer} só a vencer (${r.faturasLidas} faturas, ${r.demorouSegundos}s)`); return r; })
            .catch((e) => { ultimoErro = e?.name === "AbortError" ? "O SGP demorou demais para responder." : (e?.message || "Falha ao ler o SGP."); console.warn("[inadimplencia] falhou:", ultimoErro); })
            .finally(() => { andamento = null; });
        return andamento.promessa;
    }

    /** Devolve o que já tem e, se estiver velho (ou não houver nada), começa a refazer em segundo plano. */
    function consultar({ forcar = false } = {}) {
        const c = config();
        const velho = !pronto || agora() - new Date(pronto.geradoEm) > c.validadeMs;
        if ((velho || forcar) && !andamento) atualizar();
        return {
            dados: pronto,
            atualizando: andamento ? { lidas: andamento.lidas, total: andamento.total, desde: andamento.iniciadoEm } : null,
            erro: ultimoErro,
        };
    }

    /** O que já foi lido, sem começar uma leitura nova. */
    const espiar = () => ({ dados: pronto, atualizando: andamento ? { lidas: andamento.lidas, total: andamento.total, desde: andamento.iniciadoEm } : null, erro: ultimoErro });

    return { configurado, consultar, atualizar, espiar };
}

/** A mesma leitura serve Clientes em atraso e o cadastro da OLT: são ~4 min de SGP. */
export const servicoInadimplencia = criarServicoInadimplencia();
