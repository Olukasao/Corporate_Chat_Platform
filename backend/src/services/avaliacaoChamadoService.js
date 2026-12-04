// Resumo do chamado de uma avaliação baixa (< 5 estrelas): acha a ocorrência no SGP, pega o ÚLTIMO comentário
// (o que a equipe/técnico registrou) e monta o texto no formato que a equipe cola nos grupos:
//   NOME - link da ocorrência / comentário / AVALIAÇÃO CENTRAL DO ASSINANTE - N ESTRELA(S)
import { listarOcorrenciasUra } from "./sgpCustomerService.js";

const SGP_BASE = "https://acessanet.sgp.net.br";
const CACHE_MS = 5 * 60_000;

const ENTIDADES = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'" };

/** HTML do comentário do SGP em texto simples, mantendo as quebras de linha. */
export function htmlParaTexto(html) {
    return String(html ?? "")
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (m) => ENTIDADES[m] ?? m)
        .replace(/ /g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export const estrelasEscrito = (nota) => `${nota} ${nota === 1 ? "ESTRELA" : "ESTRELAS"}`;

export const linkOcorrencia = (id) => `${SGP_BASE}/admin/atendimento/ocorrencia/${Number(id)}/edit/`;

/** Texto pronto para colar. Sem comentário, a linha do meio é omitida. */
export function montarTexto({ cliente, id, comentario, nota }) {
    const partes = [`${String(cliente || "Cliente").toUpperCase()} - ${linkOcorrencia(id)}`];
    if (comentario) partes.push(comentario);
    partes.push(`AVALIAÇÃO CENTRAL DO ASSINANTE - ${estrelasEscrito(nota)}`);
    return partes.join("\n\n");
}

/** Último comentário da ocorrência (a lista do SGP vem do mais antigo para o mais novo; garantimos pela data). */
export function ultimoComentario(ocorrencia) {
    const lista = (Array.isArray(ocorrencia?.comentarios) ? ocorrencia.comentarios : [])
        .map((c, i) => ({ texto: htmlParaTexto(c?.comentario), autor: String(c?.usuario || ""), data: String(c?.data_cadastro || ""), i }))
        .filter((c) => c.texto);
    lista.sort((a, b) => a.data.localeCompare(b.data) || a.i - b.i);
    return lista.length ? lista[lista.length - 1] : null;
}

export function criarServicoAvaliacaoChamado({ listarOcorrencias = listarOcorrenciasUra, agora = () => Date.now() } = {}) {
    const cache = new Map();
    return {
        /** `avaliacao`: item do feed do site ({ protocolo, nota, cliente, contrato }). */
        async resumo(avaliacao) {
            const chave = `${avaliacao.protocolo}|${avaliacao.nota}`;
            const guardado = cache.get(chave);
            if (guardado && agora() - guardado.em < CACHE_MS) return guardado.dados;
            if (!avaliacao.contrato) { const e = new Error("Esta avaliação não tem contrato para consultar no SGP."); e.status = 422; throw e; }
            const ocorrencias = await listarOcorrencias(avaliacao.contrato);
            const o = ocorrencias.find((x) => String(x.numero) === String(avaliacao.protocolo));
            if (!o) { const e = new Error("Não achei esse chamado no SGP."); e.status = 404; throw e; }
            const c = ultimoComentario(o);
            const cliente = String(o.cliente || avaliacao.cliente || "").trim();
            const dados = {
                protocolo: String(o.numero), ocorrenciaId: Number(o.id), link: linkOcorrencia(o.id),
                cliente, status: String(o.status || ""), tipo: String(o.tipo || ""),
                encerradoEm: String(o.data_finalizacao || ""),
                comentario: c?.texto || "", comentarioAutor: c?.autor || "", comentarioData: c?.data || "",
                texto: montarTexto({ cliente, id: o.id, comentario: c?.texto || "", nota: avaliacao.nota }),
            };
            cache.set(chave, { em: agora(), dados });
            if (cache.size > 200) cache.clear();
            return dados;
        },
    };
}
