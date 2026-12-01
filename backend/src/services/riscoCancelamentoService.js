// Lista de clientes com risco de cancelamento para a equipe de retenção.
// Não dá para ler todos os clientes do SGP a cada pedido, então parte de quem já mostra sinais (candidatos):
//  - clientes que caíram 3 vezes ou mais nas últimas 24 h (OLT);
//  - clientes que avaliaram o atendimento com nota baixa nos últimos 90 dias.
// Cada candidato é pontuado com a mesma regra do diagnóstico (queda + chamados + fatura + avaliação).
// O cálculo roda em segundo plano e fica guardado por 30 minutos; a tela mostra o último resultado e "calculando…".
import { obterInstaveis } from "./oltInsightsService.js";
import { criarServicoAvaliacoes } from "./avaliacoesSiteService.js";

const VALIDADE_MS = 30 * 60_000;
const NOTA_BAIXA = 2;

export function criarServicoRisco({
    diagnostico,
    instaveis = obterInstaveis,
    avaliacoes = criarServicoAvaliacoes(),
    agora = () => Date.now(),
    limite = 120,
    concorrencia = 4,
} = {}) {
    const estados = new Map(); // empresaId -> { calculadoEm, itens, pendente, erro }

    async function candidatos() {
        const mapa = new Map(); // contrato -> origens
        const marcar = (contrato, origem) => {
            const id = String(contrato ?? "").replace(/\D/g, "").slice(0, 20);
            if (!id) return;
            mapa.set(id, [...new Set([...(mapa.get(id) ?? []), origem])]);
        };
        const [inst, aval] = await Promise.allSettled([instaveis(), avaliacoes.listar("90d")]);
        if (inst.status === "fulfilled") for (const c of inst.value?.clientes ?? []) marcar(c.contrato, "quedas");
        if (aval.status === "fulfilled") for (const i of aval.value?.itens ?? []) if (Number(i.nota) <= NOTA_BAIXA) marcar(i.contrato, "avaliacao");
        return [...mapa].slice(0, limite).map(([contrato, origens]) => ({ contrato, origens }));
    }

    async function calcular(empresaId) {
        const lista = await candidatos();
        const itens = [];
        let i = 0;
        await Promise.all(Array.from({ length: Math.min(concorrencia, lista.length) }, async () => {
            while (i < lista.length) {
                const alvo = lista[i++];
                try {
                    const r = await diagnostico.risco(empresaId, alvo.contrato);
                    if (r.nivel !== "baixo") itens.push({ ...r, origens: alvo.origens });
                } catch { /* cliente sem ficha no SGP: fora da lista */ }
            }
        }));
        itens.sort((a, b) => b.pontos - a.pontos || String(a.nome).localeCompare(String(b.nome), "pt-BR"));
        return { candidatos: lista.length, itens };
    }

    return {
        /** Último resultado (dispara novo cálculo se passou de 30 min ou se `forcar`). Nunca espera o cálculo terminar. */
        listar(empresaId, { forcar = false } = {}) {
            const e = estados.get(empresaId) ?? { calculadoEm: null, itens: [], candidatos: 0, pendente: null, erro: null };
            estados.set(empresaId, e);
            const velho = !e.calculadoEm || agora() - e.calculadoEm > VALIDADE_MS;
            if ((velho || forcar) && !e.pendente) {
                e.pendente = calcular(empresaId)
                    .then((r) => { e.itens = r.itens; e.candidatos = r.candidatos; e.calculadoEm = agora(); e.erro = null; })
                    .catch((err) => { e.erro = err?.message || "falha"; })
                    .finally(() => { e.pendente = null; });
            }
            return { calculando: !!e.pendente, calculadoEm: e.calculadoEm ? new Date(e.calculadoEm).toISOString() : null, candidatos: e.candidatos, erro: e.erro, itens: e.itens };
        },
        /** Para testes: espera o cálculo em andamento. */
        async aguardar(empresaId) { await estados.get(empresaId)?.pendente; },
    };
}
