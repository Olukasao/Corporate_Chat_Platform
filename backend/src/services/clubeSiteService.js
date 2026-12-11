// Painel do Clube de Vantagens (teste) para o Workspace.
// O chat consulta o servidor da Central do Assinante com um token próprio (CLUBE_INTERNO_TOKEN) e
// só repassa a quem tem a área Marketing. Sem CLUBE_SITE_URL/CLUBE_INTERNO_TOKEN fica desligado.

const TIMEOUT_MS = 20_000;

export class ErroClube extends Error {
    constructor(status, mensagem) {
        super(mensagem);
        this.status = status;
    }
}

export function lerConfigClube(env = process.env) {
    return { url: String(env.CLUBE_SITE_URL || "").trim().replace(/\/+$/, ""), token: String(env.CLUBE_INTERNO_TOKEN || "").trim() };
}

export function criarServicoClube({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
    const chamar = async (caminho, opcoes = {}) => {
        const cfg = lerConfigClube(env);
        if (!cfg.url || !cfg.token) throw new ErroClube(503, "O painel do Clube não está ligado neste servidor.");
        let resposta;
        try {
            resposta = await fetchImpl(`${cfg.url}${caminho}`, {
                ...opcoes,
                headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json", ...(opcoes.body ? { "Content-Type": "application/json" } : {}) },
                signal: AbortSignal.timeout(TIMEOUT_MS),
                redirect: "error",
            });
        } catch {
            throw new ErroClube(502, "O servidor do Clube não respondeu. Tente novamente em instantes.");
        }
        const dados = await resposta.json().catch(() => ({}));
        if (!resposta.ok) throw new ErroClube(resposta.status >= 500 ? 502 : resposta.status, dados?.error?.message || dados?.message || "Não foi possível concluir agora.");
        return dados;
    };
    return {
        configurado: () => {
            const cfg = lerConfigClube(env);
            return Boolean(cfg.url && cfg.token);
        },
        painel: () => chamar("/api/integracoes/clube/painel"),
        confirmarIndicacao: (protocolo, contrato) =>
            chamar("/api/integracoes/clube/indicacoes/confirmar", { method: "POST", body: JSON.stringify({ protocolo: String(protocolo || ""), contrato: String(contrato || "") }) }),
    };
}
