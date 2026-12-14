// Mensagens que o servidor envia em nome de alguém:
//  - "Enviar mais tarde": a pessoa agenda um texto para um horário e o servidor envia na hora certa;
//  - resposta automática da situação ("Em almoço até 13:00…") para quem manda mensagem direta.
// A gravação da mensagem (validação, conversa, auditoria) fica nas funções registradas pelo Routes.js,
// as mesmas regras do envio normal; aqui fica o agendamento e a entrega em tempo real pelo socket.
import db from "../db/db.js";
import { servicoSituacao, textoRespostaAutomatica } from "./situacaoService.js";

export const AGENDADA_MAX_DIAS = 60;
export const AGENDADA_MIN_MS = 60_000;
export const AGENDADAS_POR_PESSOA = 50;
const TEXTO_MAX = 5000;

let envio = null; // { direta({ usuario, destinatarioId, texto }), grupo({ usuario, grupoId, texto }) }
/** Chamado pelo Routes.js com as funções de gravação do envio normal. */
export function configurarEnvio(funcoes) { envio = funcoes; }

const erro = (status, mensagem) => Object.assign(new Error(mensagem), { status });

let tabelaPronta = null;
export const garantirTabelaAgendadas = (banco = db) => {
    tabelaPronta ??= banco.query(`
        CREATE TABLE IF NOT EXISTS chat_mensagens_agendadas (
            id INT AUTO_INCREMENT PRIMARY KEY,
            empresa_id INT NOT NULL,
            remetente_id INT NOT NULL,
            destino_tipo ENUM('direta', 'grupo') NOT NULL,
            destino_id INT NOT NULL,
            mensagem TEXT NOT NULL,
            enviar_em DATETIME NOT NULL,
            status ENUM('pendente', 'enviando', 'enviada', 'cancelada', 'falhou') NOT NULL DEFAULT 'pendente',
            mensagem_id INT NULL,
            erro VARCHAR(255) NULL,
            criada_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            enviada_em DATETIME NULL,
            INDEX idx_agendadas_fila (status, enviar_em),
            INDEX idx_agendadas_dono (remetente_id, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((e) => { tabelaPronta = null; throw e; });
    return tabelaPronta;
};

/** Confere o pedido de agendamento; devolve os dados limpos ou lança erro com status 400. */
export function validarAgendamento({ destino_tipo, destino_id, mensagem, enviar_em }, agora = Date.now()) {
    if (destino_tipo !== "direta" && destino_tipo !== "grupo") throw erro(400, "Destino inválido.");
    const destinoId = Number(destino_id);
    if (!Number.isInteger(destinoId) || destinoId <= 0) throw erro(400, "Destino inválido.");
    const texto = typeof mensagem === "string" ? mensagem.trim() : "";
    if (!texto) throw erro(400, "Escreva a mensagem antes de agendar.");
    if (texto.length > TEXTO_MAX) throw erro(400, "Mensagem muito longa.");
    const quando = new Date(enviar_em);
    if (!enviar_em || Number.isNaN(quando.getTime())) throw erro(400, "Horário inválido.");
    if (quando.getTime() < agora + AGENDADA_MIN_MS - 5_000) throw erro(400, "Escolha um horário pelo menos 1 minuto à frente.");
    if (quando.getTime() > agora + AGENDADA_MAX_DIAS * 86_400_000) throw erro(400, `Só dá para agendar até ${AGENDADA_MAX_DIAS} dias à frente.`);
    return { destinoTipo: destino_tipo, destinoId, texto, quando };
}

const publica = (r) => ({
    id: r.id,
    destino_tipo: r.destino_tipo,
    destino_id: r.destino_id,
    mensagem: r.mensagem,
    enviar_em: new Date(r.enviar_em).toISOString(),
    status: r.status,
    erro: r.erro || null,
});

/** Grava o agendamento. A permissão de falar com o destino é conferida aqui e de novo na hora de enviar. */
export async function agendar({ usuario, dados, podeEnviarPara }) {
    const v = validarAgendamento(dados);
    await garantirTabelaAgendadas();
    if (!(await podeEnviarPara(v.destinoTipo, v.destinoId))) throw erro(403, "Você não pode enviar mensagem para este destino.");
    const [[{ total }]] = await db.query(
        "SELECT COUNT(*) AS total FROM chat_mensagens_agendadas WHERE remetente_id = ? AND status = 'pendente'",
        [usuario.id],
    );
    if (Number(total) >= AGENDADAS_POR_PESSOA) throw erro(400, `Você já tem ${AGENDADAS_POR_PESSOA} mensagens agendadas. Cancele alguma antes.`);
    const [r] = await db.query(
        `INSERT INTO chat_mensagens_agendadas (empresa_id, remetente_id, destino_tipo, destino_id, mensagem, enviar_em)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [usuario.empresa_id, usuario.id, v.destinoTipo, v.destinoId, v.texto, v.quando],
    );
    return publica({ id: r.insertId, destino_tipo: v.destinoTipo, destino_id: v.destinoId, mensagem: v.texto, enviar_em: v.quando, status: "pendente" });
}

/** Agendadas pendentes da própria pessoa (todas, ou só de uma conversa/grupo). */
export async function listarAgendadas({ usuario, destinoTipo = null, destinoId = null }) {
    await garantirTabelaAgendadas();
    const filtro = destinoTipo ? " AND destino_tipo = ? AND destino_id = ?" : "";
    const [rows] = await db.query(
        `SELECT id, destino_tipo, destino_id, mensagem, enviar_em, status, erro
         FROM chat_mensagens_agendadas
         WHERE remetente_id = ? AND empresa_id = ? AND status IN ('pendente', 'falhou')${filtro}
         ORDER BY enviar_em ASC LIMIT 100`,
        [usuario.id, usuario.empresa_id, ...(destinoTipo ? [destinoTipo, Number(destinoId)] : [])],
    );
    return rows.map(publica);
}

/** Cancela (ou dispensa a que falhou). Só o dono mexe. */
export async function cancelarAgendada({ usuario, id }) {
    await garantirTabelaAgendadas();
    const [r] = await db.query(
        "UPDATE chat_mensagens_agendadas SET status = 'cancelada' WHERE id = ? AND remetente_id = ? AND status IN ('pendente', 'falhou')",
        [Number(id), usuario.id],
    );
    if (!r.affectedRows) throw erro(404, "Mensagem agendada não encontrada (talvez já tenha sido enviada).");
}

async function usuarioPorId(id) {
    const [rows] = await db.query(
        "SELECT id, nome, avatar, empresa_id, perfil FROM usuarios WHERE id = ? AND deletado_em IS NULL LIMIT 1",
        [id],
    );
    return rows[0] || null;
}

function usuariosNaSala(io, sala) {
    const ids = new Set();
    io?.sockets?.adapter?.rooms?.get(sala)?.forEach((socketId) => {
        const u = Number(io.sockets.sockets.get(socketId)?.data?.usuarioId);
        if (u) ids.add(u);
    });
    return [...ids];
}

/** Mesmo formato do envio pelo socket, para o app tratar igual a uma mensagem digitada. */
export function emitirDireta(io, { msg, remetente, destinatarioId, conversaId }) {
    const dados = {
        id: msg.id, remetente_id: remetente.id, usuario_id: Number(destinatarioId), conversa_id: conversaId,
        remetente_nome: remetente.nome, remetente_avatar: remetente.avatar ?? null,
        mensagem: msg.mensagem, tipo_mensagem: "texto", anexo_nome: null, anexo_mime: null, sticker_id: null,
        resposta_mensagem_id: null, lida: false, entregue_em: null, lida_em: null, reacoes: [], criada_em: msg.criada_em,
    };
    io?.to(`conversa_${conversaId}`).emit("receive_direct_message", dados);
    io?.to(`user_${destinatarioId}`).emit("new_direct_message_notification", { ...dados, preview: String(msg.mensagem).slice(0, 50) });
    // Quem enviou também vê a mensagem aparecer (o app pode estar sem a sala da conversa).
    io?.to(`user_${remetente.id}`).emit("new_direct_message_notification", { ...dados, preview: String(msg.mensagem).slice(0, 50) });
}

export async function emitirGrupo(io, { msg, remetente, grupoId }) {
    const sala = `grupo_${grupoId}`;
    const presentes = usuariosNaSala(io, sala);
    if (presentes.length) {
        await db.query(
            `INSERT INTO leituras_mensagens (mensagem_id, usuario_id, entregue_em, lida_em) VALUES ?
             ON DUPLICATE KEY UPDATE entregue_em = COALESCE(leituras_mensagens.entregue_em, VALUES(entregue_em))`,
            [presentes.filter((u) => u !== Number(remetente.id)).map((u) => [msg.id, u, new Date(), null]).concat([[msg.id, remetente.id, new Date(), new Date()]])],
        ).catch((e) => console.error("[agendadas] entrega no grupo:", e?.message));
    }
    io?.to(sala).emit("receive_group_message", {
        id: msg.id, remetente_id: remetente.id, grupo_id: Number(grupoId), grupo_nome: msg.grupo_nome ?? null,
        remetente_nome: remetente.nome, remetente_avatar: remetente.avatar ?? null,
        mensagem: msg.mensagem, tipo_mensagem: "texto", anexo_nome: null, anexo_mime: null, sticker_id: null,
        resposta_mensagem_id: null, mencoes: msg.mencoes || [], lida: false,
        total_entregas: Math.max(presentes.length, 1), total_leituras: 1, reacoes: [], criada_em: msg.criada_em,
    });
}

/** Envia uma agendada (já reservada como 'enviando'). */
async function enviarAgendada(io, item) {
    if (!envio) throw new Error("envio não configurado");
    const remetente = await usuarioPorId(item.remetente_id);
    if (!remetente || Number(remetente.empresa_id) !== Number(item.empresa_id)) throw erro(400, "Quem agendou não está mais ativo.");
    if (item.destino_tipo === "direta") {
        const msg = await envio.direta({ usuario: remetente, destinatarioId: item.destino_id, texto: item.mensagem });
        emitirDireta(io, { msg, remetente, destinatarioId: item.destino_id, conversaId: msg.conversa_id });
        return msg.id;
    }
    const msg = await envio.grupo({ usuario: remetente, grupoId: item.destino_id, texto: item.mensagem });
    await emitirGrupo(io, { msg, remetente, grupoId: item.destino_id });
    return msg.id;
}

/** Envia o que já chegou na hora. Cada item é reservado com UPDATE condicional: nunca sai duas vezes. */
export async function processarAgendadas(io) {
    await garantirTabelaAgendadas();
    const [fila] = await db.query(
        "SELECT * FROM chat_mensagens_agendadas WHERE status = 'pendente' AND enviar_em <= NOW() ORDER BY enviar_em ASC LIMIT 30",
    );
    let enviadas = 0;
    for (const item of fila) {
        const [reserva] = await db.query("UPDATE chat_mensagens_agendadas SET status = 'enviando' WHERE id = ? AND status = 'pendente'", [item.id]);
        if (!reserva.affectedRows) continue;
        try {
            const mensagemId = await enviarAgendada(io, item);
            await db.query("UPDATE chat_mensagens_agendadas SET status = 'enviada', mensagem_id = ?, enviada_em = NOW() WHERE id = ?", [mensagemId, item.id]);
            enviadas += 1;
        } catch (e) {
            const motivo = e?.status ? e.message : "Erro ao enviar.";
            console.error(`[agendadas] ${item.id} falhou:`, e?.message);
            await db.query("UPDATE chat_mensagens_agendadas SET status = 'falhou', erro = ? WHERE id = ?", [String(motivo).slice(0, 250), item.id]);
            io?.to(`user_${item.remetente_id}`).emit("agendada_falhou", { id: item.id, erro: motivo });
        }
    }
    return enviadas;
}

/** Confere a fila a cada 20 s. Se o servidor caiu no meio de um envio, a que ficou em 'enviando' volta para a fila. */
export function iniciarAgendadas(io, { intervaloMs = 20_000 } = {}) {
    garantirTabelaAgendadas()
        .then(() => db.query("UPDATE chat_mensagens_agendadas SET status = 'pendente' WHERE status = 'enviando' AND mensagem_id IS NULL"))
        .catch((e) => console.error("[agendadas] preparar:", e?.message));
    let rodando = false;
    const tick = async () => {
        if (rodando) return;
        rodando = true;
        try { await processarAgendadas(io); } catch (e) { console.error("[agendadas] fila:", e?.message); } finally { rodando = false; }
    };
    const timer = setInterval(tick, intervaloMs);
    timer.unref?.();
    return () => clearInterval(timer);
}

// ---------- Resposta automática ----------
const jaRespondido = new Map(); // "destinatario:remetente" -> versão da situação
const ATRASO_RESPOSTA_MS = 1200; // deixa a mensagem original chegar antes da resposta

/**
 * Depois de uma mensagem direta: se quem recebeu marcou situação com resposta automática,
 * responde uma vez para quem mandou (de novo só se a situação mudar).
 */
export async function respostaAutomatica({ io, remetente, destinatarioId, situacoes = servicoSituacao }) {
    if (!envio || Number(remetente.id) === Number(destinatarioId)) return null;
    const sit = await situacoes.paraRespostaAutomatica(remetente.empresa_id, destinatarioId);
    if (!sit) return null;
    const chave = `${destinatarioId}:${remetente.id}`;
    if (jaRespondido.get(chave) === sit.versao) return null;
    jaRespondido.set(chave, sit.versao);
    if (jaRespondido.size > 5000) jaRespondido.delete(jaRespondido.keys().next().value);
    const texto = textoRespostaAutomatica(sit);
    if (!texto) return null;
    const dono = await usuarioPorId(destinatarioId);
    if (!dono || Number(dono.empresa_id) !== Number(remetente.empresa_id)) return null;
    await new Promise((r) => setTimeout(r, ATRASO_RESPOSTA_MS));
    const msg = await envio.direta({ usuario: dono, destinatarioId: remetente.id, texto, automatica: true });
    emitirDireta(io, { msg, remetente: dono, destinatarioId: remetente.id, conversaId: msg.conversa_id });
    return msg.id;
}
