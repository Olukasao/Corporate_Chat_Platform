// Aviso no Workspace a cada login recusado no painel do site (acessanet.com.br/bastidores).
// O site fica na internet e o chat na rede local, então o chat é quem consulta: a cada POLL_MS
// pede ao site as tentativas novas (mesmo token do feed de contratações) e repassa por socket
// só para o dono (sala "seguranca_site", ver entrarSalasDoUsuario no server.js).
//
// - seguranca:admin-login-falha -> { itens: [{ id, bloqueado, email, emailExiste, ip, quando }] }
//
// O que já tinha acontecido antes de o chat subir não gera aviso (a 1ª leitura só guarda o último id).

export const SALA_SEGURANCA_SITE = "seguranca_site";
const EVENTO = "seguranca:admin-login-falha";
const TIMEOUT_MS = 10_000;

const lerConfig = () => {
    const base = (process.env.CONTRATACOES_FEED_URL || "https://acessanet.com.br/api/integracoes/contratacoes/pendentes").trim();
    return {
        URL: (process.env.SEGURANCA_ADMIN_FALHAS_URL
            || base.replace(/\/contratacoes\/pendentes\/?$/, "/seguranca/admin-login-falhas")).trim(),
        TOKEN: (process.env.CONTRATACOES_FEED_TOKEN || "").trim(),
        POLL_MS: Math.max(10_000, Number(process.env.SEGURANCA_ADMIN_FALHAS_POLL_MS || 15_000)),
    };
};

const texto = (valor, limite = 80) => String(valor ?? "").trim().slice(0, limite);

export function normalizarFalhas(payload = {}) {
    const itens = (Array.isArray(payload.items) ? payload.items : [])
        .map((item) => ({
            id: Number(item?.id),
            bloqueado: Boolean(item?.bloqueado),
            email: texto(item?.email, 120) || null,
            emailExiste: Boolean(item?.emailExiste),
            ip: texto(item?.ip, 64) || null,
            quando: texto(item?.quando, 40),
        }))
        .filter((item) => Number.isInteger(item.id) && item.id > 0)
        .sort((a, b) => a.id - b.id);
    const ultimoId = Number(payload.ultimoId);
    return { ultimoId: Number.isInteger(ultimoId) && ultimoId >= 0 ? ultimoId : null, itens };
}

export function iniciarAvisoAdminLoginFalhas(io, { buscar = fetch } = {}) {
    const { URL, TOKEN, POLL_MS } = lerConfig();
    if (!TOKEN) {
        console.warn("Segurança: CONTRATACOES_FEED_TOKEN não configurado; aviso de login recusado no painel do site desligado.");
        return () => {};
    }

    let ultimoVisto = null;
    let timer;
    let parado = false;

    const consultar = async () => {
        try {
            const url = ultimoVisto === null ? URL : `${URL}?depois=${ultimoVisto}`;
            const resposta = await buscar(url, {
                headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (resposta.status === 404) return; // site ainda sem a rota
            if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
            const { ultimoId, itens } = normalizarFalhas(await resposta.json());
            if (ultimoVisto !== null && itens.length) io.to(SALA_SEGURANCA_SITE).emit(EVENTO, { itens });
            if (ultimoId !== null) ultimoVisto = Math.max(ultimoVisto ?? 0, ultimoId);
        } catch (erro) {
            console.warn("Segurança: falha ao consultar logins recusados do painel do site:", erro?.message || erro);
        } finally {
            if (!parado) timer = setTimeout(consultar, POLL_MS);
        }
    };

    timer = setTimeout(consultar, 3_000);
    return () => { parado = true; clearTimeout(timer); };
}

/** Busca as `limite` tentativas de login recusadas mais recentes direto do site (para o Admin). */
export async function listarAdminLoginFalhas(limite = 100, { buscar = fetch } = {}) {
    const { URL, TOKEN } = lerConfig();
    if (!TOKEN) return { configurado: false, itens: [] };
    const n = Math.min(Math.max(1, Number(limite) || 100), 500);
    const resposta = await buscar(`${URL}?recentes=${n}`, {
        headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
    const { itens } = normalizarFalhas(await resposta.json());
    // Mais recente primeiro para a tela.
    return { configurado: true, itens: itens.slice().reverse() };
}
