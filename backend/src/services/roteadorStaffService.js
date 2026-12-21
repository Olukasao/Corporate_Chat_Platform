// Leitura do roteador do cliente para a equipe (diagnóstico). O roteador só é consultado pelo agente interno, através da Central
// do site (modo somente leitura). Enquanto a Central não tiver a rota de leitura da equipe, devolve "não consultado".
const TIMEOUT_MS = 25_000;

const lerConfig = (env) => ({
    url: (env.WIFI_LEITURA_URL || "https://acessanet.com.br/api/integracoes/wifi/leitura").trim(),
    token: (env.CONTRATACOES_FEED_TOKEN || "").trim(),
});

/** Traduz a resposta da Central para o que o diagnóstico entende. */
export function normalizarLeitura(corpo) {
    const estado = String(corpo?.estado ?? "");
    if (estado === "ok") return { estado: "ok", vendor: String(corpo.vendor ?? "").slice(0, 32), model: String(corpo.model ?? "").slice(0, 64), redes: (Array.isArray(corpo.redes) ? corpo.redes : []).map((r) => String(r).slice(0, 8)).slice(0, 2), sessaoOnline: typeof corpo.sessaoOnline === "boolean" ? corpo.sessaoOnline : null, podeTrocar: corpo.podeTrocar === true, nomes: Object.fromEntries(Object.entries(corpo.nomes && typeof corpo.nomes === "object" ? corpo.nomes : {}).filter(([k, v]) => /^(2\.4|5)$/.test(k) && typeof v === "string").map(([k, v]) => [k, v.slice(0, 40)])) };
    if (["inacessivel", "agente_offline", "nao_suportado"].includes(estado)) return { estado };
    return { estado: "nao_consultado" };
}

export function criarServicoRoteadorStaff({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
    return {
        async ler(contrato) {
            const { url, token } = lerConfig(env);
            if (!token) return { estado: "nao_consultado" };
            try {
                const resposta = await fetchImpl(url, {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
                    body: JSON.stringify({ contrato: String(contrato).replace(/\D/g, "").slice(0, 12) }),
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                    redirect: "error",
                });
                if (resposta.status === 404) return { estado: "nao_consultado" }; // Central ainda sem a rota
                if (!resposta.ok) return { estado: "agente_offline" };
                return normalizarLeitura(await resposta.json());
            } catch {
                return { estado: "agente_offline" };
            }
        },
    };
}

export const servicoRoteadorStaff = criarServicoRoteadorStaff();
