// Agente de Áudio: manda um áudio em DM pro bot "Áudio AcessaNet" e ele toca em todos os PCs com o
// AcessaNet Microsip Audio Agent instalado (app separado do Workspace, roda em segundo plano no Windows).
//
// Dois usuários de sistema:
//  - BOT (AUDIO_BOT_EMAIL): recebe a mensagem com o áudio, não faz login (senha inválida de propósito).
//  - AGENTE (AUDIO_AGENT_EMAIL): conta de serviço única que todo PC usa pra logar via /login normal e
//    entrar na sala "audio_agents" pelo socket. Senha real, igual qualquer usuário.
import bcrypt from "bcrypt";
import db from "../db/db.js";

export const AUDIO_BOT_EMAIL = "audio.bot@acessanet.interno";
export const AUDIO_BOT_NOME = "Áudio AcessaNet";
export const AUDIO_AGENT_EMAIL = "agente.audio@acessanet.interno";

export async function garantirBotAudio(empresaId) {
    const [achado] = await db.query("SELECT id FROM usuarios WHERE email = ? AND empresa_id = ? LIMIT 1", [AUDIO_BOT_EMAIL, empresaId]);
    if (achado[0]) return achado[0].id;
    const [r] = await db.query(
        "INSERT INTO usuarios (nome, email, senha, empresa_id, perfil, status) VALUES (?, ?, '!', ?, 'usuario', 'online')",
        [AUDIO_BOT_NOME, AUDIO_BOT_EMAIL, empresaId],
    );
    return r.insertId;
}

/** Cria (ou troca a senha de) a conta de serviço que os PCs usam pra logar. Só roda sob pedido explícito do admin. */
export async function definirContaDoAgente(empresaId, senhaPlano) {
    const hash = await bcrypt.hash(senhaPlano, 10);
    const [achado] = await db.query("SELECT id FROM usuarios WHERE email = ? AND empresa_id = ? LIMIT 1", [AUDIO_AGENT_EMAIL, empresaId]);
    if (achado[0]) {
        await db.query("UPDATE usuarios SET senha = ? WHERE id = ?", [hash, achado[0].id]);
        return achado[0].id;
    }
    const [r] = await db.query(
        "INSERT INTO usuarios (nome, email, senha, empresa_id, perfil, status) VALUES (?, ?, ?, ?, 'usuario', 'offline')",
        ["Agente de Áudio (PC)", AUDIO_AGENT_EMAIL, hash, empresaId],
    );
    return r.insertId;
}

export async function ehContaDoAgente(usuario) {
    return usuario?.email === AUDIO_AGENT_EMAIL;
}

const cacheBotPorEmpresa = new Map();
export async function botIdDaEmpresa(empresaId) {
    if (cacheBotPorEmpresa.has(empresaId)) return cacheBotPorEmpresa.get(empresaId);
    const id = await garantirBotAudio(empresaId);
    cacheBotPorEmpresa.set(empresaId, id);
    return id;
}
