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

const ADMIN_POST = new Set(["/campanhas", "/campanhas/editar", "/premios", "/premios/remover", "/regulamento", "/acao", "/ganhadores/entrega"]);

export function caminhoAdminPermitido(metodo, caminho) {
    if (metodo === "GET") return caminho === "/painel" || caminho === "/painel?arquivadas=1" || /^\/campanhas\/[0-9a-f-]{36}\/regulamento$/.test(caminho);
    return metodo === "POST" && ADMIN_POST.has(caminho);
}

export function lerConfigClube(env = process.env) {
    return { url: String(env.CLUBE_SITE_URL || "").trim().replace(/\/+$/, ""), token: String(env.CLUBE_INTERNO_TOKEN || "").trim() };
}

export function criarServicoClube({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
    const chamar = async (caminho, opcoes = {}, extras = {}) => {
        const cfg = lerConfigClube(env);
        if (!cfg.url || !cfg.token) throw new ErroClube(503, "O painel do Clube não está ligado neste servidor.");
        let resposta;
        try {
            resposta = await fetchImpl(`${cfg.url}${caminho}`, {
                ...opcoes,
                headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json", ...(opcoes.body ? { "Content-Type": "application/json" } : {}), ...extras },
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
        /**
         * Sorteios, prêmios e ganhadores (mesmo token). Só os caminhos da lista abaixo; o nome de quem
         * clicou vai no cabeçalho x-clube-por e fica na auditoria do sorteio.
         */
        admin: (metodo, caminho, corpo, por) => {
            if (!caminhoAdminPermitido(metodo, caminho)) throw new ErroClube(404, "Ação do Clube não encontrada.");
            const extras = por ? { "x-clube-por": encodeURIComponent(String(por).slice(0, 80)) } : {};
            return chamar(`/api/integracoes/clube/admin${caminho}`, metodo === "POST" ? { method: "POST", body: JSON.stringify(corpo ?? {}) } : {}, extras);
        },
        confirmarIndicacao: (protocolo, contrato) =>
            chamar("/api/integracoes/clube/indicacoes/confirmar", { method: "POST", body: JSON.stringify({ protocolo: String(protocolo || ""), contrato: String(contrato || "") }) }),
    };
}
