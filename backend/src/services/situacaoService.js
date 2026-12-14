// Situação de presença além de online/ausente: manual ("almoço", "em visita"…) e automática ("em ligação").
// A manual fica no banco (sobrevive a reinício) e pode ter hora para acabar; "em ligação" vive só na memória.
import db from "../db/db.js";

export const SITUACOES = {
    almoco: "Em almoço",
    visita: "Em visita",
    reuniao: "Em reunião",
    ocupado: "Ocupado",
};
export const RECADO_MAX = 140;
export const LIGACAO_MAX_MS = 3 * 60 * 60_000; // se o app travar no meio da ligação, some sozinho

let pronta = null;
export const garantirTabelaSituacao = (banco = db) => {
    pronta ??= banco.query(`
        CREATE TABLE IF NOT EXISTS usuario_situacao (
            empresa_id INT NOT NULL,
            usuario_id INT NOT NULL,
            situacao VARCHAR(20) NOT NULL,
            ate DATETIME NULL,
            atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (empresa_id, usuario_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `)
        // Recado opcional ("Volto às 13h") e resposta automática para quem mandar mensagem direta.
        .then(() => banco.query("ALTER TABLE usuario_situacao ADD COLUMN IF NOT EXISTS recado VARCHAR(140) NULL"))
        .then(() => banco.query("ALTER TABLE usuario_situacao ADD COLUMN IF NOT EXISTS responder TINYINT(1) NOT NULL DEFAULT 0"))
        .catch((e) => { pronta = null; throw e; });
    return pronta;
};

/** Situação que vale agora: ligação > manual (se não venceu) > nenhuma. */
export function situacaoEfetiva({ manual, ate, ligacaoDesde, recado = null, responder = false }, agora = Date.now()) {
    if (ligacaoDesde && agora - ligacaoDesde < LIGACAO_MAX_MS) return { situacao: "ligacao", ate: null, recado: null, responder: false };
    if (manual && SITUACOES[manual] && (!ate || new Date(ate).getTime() > agora))
        return { situacao: manual, ate: ate ? new Date(ate).toISOString() : null, recado: recado ? String(recado) : null, responder: Boolean(Number(responder)) };
    return { situacao: null, ate: null, recado: null, responder: false };
}

/** Limpa o recado: uma linha, sem espaços sobrando, no máximo 140 caracteres. */
export function limparRecado(valor) {
    const texto = String(valor ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return texto ? texto.slice(0, RECADO_MAX) : null;
}

const HORA_SP = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

/** Texto da resposta automática, ex.: "Resposta automática: Em almoço até 13:00. Volto já!" */
export function textoRespostaAutomatica({ situacao, ate, recado }) {
    const nome = SITUACOES[situacao];
    if (!nome) return null;
    const ateTexto = ate ? ` até ${HORA_SP.format(new Date(ate))}` : "";
    return `🤖 Resposta automática: ${nome}${ateTexto}.${recado ? ` ${recado}` : " Respondo assim que puder."}`;
}

export function criarServicoSituacao({ banco = db, agora = () => Date.now() } = {}) {
    const emLigacao = new Map(); // "empresa:usuario" -> desde (ms)
    const chave = (e, u) => `${e}:${u}`;

    const linhaManual = async (empresaId, usuarioId) => {
        await garantirTabelaSituacao(banco);
        const [rows] = await banco.query("SELECT situacao, ate, recado, responder, atualizado_em FROM usuario_situacao WHERE empresa_id = ? AND usuario_id = ?", [empresaId, usuarioId]);
        return rows[0] || null;
    };
    const efetivaDe = async (empresaId, usuarioId) => {
        const m = await linhaManual(empresaId, usuarioId);
        return situacaoEfetiva({ manual: m?.situacao, ate: m?.ate, recado: m?.recado, responder: m?.responder, ligacaoDesde: emLigacao.get(chave(empresaId, usuarioId)) }, agora());
    };

    return {
        async listar(empresaId) {
            await garantirTabelaSituacao(banco);
            const [rows] = await banco.query("SELECT usuario_id, situacao, ate, recado, responder FROM usuario_situacao WHERE empresa_id = ?", [empresaId]);
            const mapa = new Map(rows.map((r) => [Number(r.usuario_id), r]));
            for (const k of emLigacao.keys()) { const [e, u] = k.split(":"); if (Number(e) === Number(empresaId) && !mapa.has(Number(u))) mapa.set(Number(u), {}); }
            const itens = [];
            for (const [usuario_id, r] of mapa) {
                const ef = situacaoEfetiva({ manual: r.situacao, ate: r.ate, recado: r.recado, responder: r.responder, ligacaoDesde: emLigacao.get(chave(empresaId, usuario_id)) }, agora());
                if (ef.situacao) itens.push({ usuario_id, ...ef });
            }
            return itens;
        },

        /** minutos = null/0 fica até a pessoa mudar; situacao = null volta ao normal. */
        async definir(empresaId, usuarioId, situacao, minutos, { recado = null, responder = false } = {}) {
            await garantirTabelaSituacao(banco);
            if (situacao === null) {
                await banco.query("DELETE FROM usuario_situacao WHERE empresa_id = ? AND usuario_id = ?", [empresaId, usuarioId]);
            } else {
                if (!SITUACOES[situacao]) { const e = new Error("Situação inválida."); e.status = 400; throw e; }
                const min = Math.min(12 * 60, Math.max(0, Math.floor(Number(minutos) || 0)));
                const ate = min ? new Date(agora() + min * 60_000) : null;
                await banco.query(
                    `INSERT INTO usuario_situacao (empresa_id, usuario_id, situacao, ate, recado, responder) VALUES (?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE situacao = VALUES(situacao), ate = VALUES(ate), recado = VALUES(recado), responder = VALUES(responder), atualizado_em = CURRENT_TIMESTAMP`,
                    [empresaId, usuarioId, situacao, ate, limparRecado(recado), responder ? 1 : 0],
                );
            }
            return efetivaDe(empresaId, usuarioId);
        },

        async marcarLigacao(empresaId, usuarioId, ativa) {
            if (ativa) emLigacao.set(chave(empresaId, usuarioId), agora()); else emLigacao.delete(chave(empresaId, usuarioId));
            return efetivaDe(empresaId, usuarioId);
        },

        efetiva: efetivaDe,

        /**
         * Situação manual com resposta automática ligada (ou null). `versao` muda a cada nova escolha,
         * para a resposta sair de novo quando a pessoa muda a situação.
         */
        async paraRespostaAutomatica(empresaId, usuarioId) {
            if (emLigacao.has(chave(empresaId, usuarioId))) return null;
            const m = await linhaManual(empresaId, usuarioId);
            const ef = situacaoEfetiva({ manual: m?.situacao, ate: m?.ate, recado: m?.recado, responder: m?.responder }, agora());
            if (!ef.situacao || !ef.responder) return null;
            return { ...ef, versao: `${m.situacao}|${m.ate ? new Date(m.ate).getTime() : 0}|${m.atualizado_em ? new Date(m.atualizado_em).getTime() : 0}` };
        },
    };
}

export const servicoSituacao = criarServicoSituacao();
