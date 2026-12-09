// Aviso à equipe quando um cliente abre um chamado pelo site (Central do Cliente).
// Consulta o feed de chamados do site (mesmo token do resumo de marketing; o token fica só aqui) e avisa a sala
// "chamados_site" (quem tem a área Chamados). Só vai nome, assunto e protocolo: o CPF continua mascarado.
import { criarServicoChamados } from "./chamadosSiteService.js";
import { lerConfigMarketing } from "./marketingSiteService.js";

export const SALA_CHAMADOS_SITE = "chamados_site";
const EVENTO = "chamado:site";

const texto = (v, n = 160) => String(v ?? "").trim().slice(0, n);

export function normalizarChamadosSite(itens) {
    return (Array.isArray(itens) ? itens : [])
        .map((i) => ({
            protocolo: texto(i?.protocol, 60),
            cliente: texto(i?.customerName, 120),
            contrato: texto(i?.contractId, 40),
            assunto: texto(i?.title, 160),
            abertoEm: texto(i?.openedAt, 40),
        }))
        .filter((i) => i.protocolo);
}

/** Chamados que não estavam na leitura anterior. `vistos` null = primeira leitura (não avisa, só memoriza). */
export function selecionarNovosChamadosSite(chamados, vistos) {
    if (!vistos) return [];
    return chamados.filter((c) => !vistos.has(c.protocolo));
}

/** Consulta o site de tempos em tempos e avisa a sala quando entra chamado novo aberto pelo cliente. */
export function iniciarChamadosSiteAviso(io, { servico = criarServicoChamados(), env = process.env } = {}) {
    const { token } = lerConfigMarketing(env);
    if (!token) return () => {};
    const intervalo = Math.max(30_000, Number(env.CHAMADOS_SITE_POLL_MS || 45_000));
    let vistos = null;
    let parado = false;
    let timer;
    const ciclo = async () => {
        try {
            const dados = await servico.listar({ period: "today", limit: 50 });
            const chamados = normalizarChamadosSite(dados?.items);
            const novos = selecionarNovosChamadosSite(chamados, vistos);
            vistos = new Set([...(vistos ?? []), ...chamados.map((c) => c.protocolo)]);
            if (novos.length) io.to(SALA_CHAMADOS_SITE).emit(EVENTO, { itens: novos.slice(0, 5), total: novos.length });
        } catch (e) {
            if (vistos) console.error("Chamados do site: site indisponível:", e?.message);
        }
        if (!parado) timer = setTimeout(ciclo, intervalo);
    };
    ciclo();
    return () => { parado = true; clearTimeout(timer); };
}
