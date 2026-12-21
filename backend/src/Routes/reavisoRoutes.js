// Reavisar: a notificação de uma mensagem aparece de novo, com som mais alto, para quem a recebeu.
// Montado em /api/reaviso. Só o setor NOC (REAVISO_SETORES, padrão "NOC") e o Lucas (REAVISO_USUARIOS, padrão "lucas"),
// só em conversa/grupo de que a pessoa participa, com limite contra excesso.
import { Router } from "express";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { primeiroNome } from "../services/funcoesService.js";

const router = Router();
router.use(authMiddleware);

const lista = (v) => String(v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const usuariosPermitidos = () => lista(process.env.REAVISO_USUARIOS ?? "lucas").map((s) => primeiroNome(s)).filter(Boolean);
const setoresPermitidos = () => lista(process.env.REAVISO_SETORES ?? "NOC");
/** Pelo nome (Lucas) ou pelo setor da pessoa no banco (NOC). */
async function podeReavisar(user) {
    if (usuariosPermitidos().includes(primeiroNome(user?.nome))) return true;
    const [[r]] = await db.query("SELECT s.nome FROM usuarios u JOIN setores s ON s.id = u.setor_id WHERE u.id = ? LIMIT 1", [user?.id]);
    return Boolean(r?.nome) && setoresPermitidos().includes(String(r.nome).trim().toLowerCase());
}

// Contra excesso (o aviso toca som alto): por pessoa, 5 em 10 minutos; a mesma mensagem, 1 vez a cada 2 minutos.
const POR_PESSOA = { limite: 5, janelaMs: 10 * 60_000 };
const MESMA_MENSAGEM_MS = 2 * 60_000;
const usosPorPessoa = new Map();
const ultimaPorMensagem = new Map();
export function conferirLimite(usuarioId, mensagemId, agora = Date.now()) {
    const ultima = ultimaPorMensagem.get(mensagemId);
    if (ultima && agora - ultima < MESMA_MENSAGEM_MS) return `Esta mensagem acabou de ser avisada de novo. Espere ${Math.ceil((MESMA_MENSAGEM_MS - (agora - ultima)) / 1000)} s.`;
    const recentes = (usosPorPessoa.get(usuarioId) ?? []).filter((t) => agora - t < POR_PESSOA.janelaMs);
    if (recentes.length >= POR_PESSOA.limite) return "Você já avisou de novo várias vezes. Espere alguns minutos.";
    return null;
}
function registrarUso(usuarioId, mensagemId, agora = Date.now()) {
    usosPorPessoa.set(usuarioId, [...(usosPorPessoa.get(usuarioId) ?? []).filter((t) => agora - t < POR_PESSOA.janelaMs), agora]);
    ultimaPorMensagem.set(mensagemId, agora);
    if (ultimaPorMensagem.size > 2000) for (const [k, t] of ultimaPorMensagem) if (agora - t >= MESMA_MENSAGEM_MS) ultimaPorMensagem.delete(k);
}

const resumo = (m) => {
    const t = String(m.tipo_mensagem || "texto");
    if (t === "imagem") return "Imagem";
    if (t === "audio") return "Áudio";
    if (t === "arquivo") return "Arquivo";
    if (t === "sticker") return "Figurinha";
    return String(m.mensagem || "").replace(/<[^>]*>/g, "").slice(0, 200);
};

router.get("/pode", async (req, res) => {
    try { res.json({ pode: await podeReavisar(req.user) }); } catch { res.json({ pode: false }); }
});

router.post("/mensagem/:id", async (req, res) => {
    try {
        if (!(await podeReavisar(req.user))) return res.status(403).json({ error: "Só o NOC pode avisar de novo." });
        const id = /^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : null;
        if (!id) return res.status(400).json({ error: "Mensagem inválida." });
        const [[m]] = await db.query(
            "SELECT id, remetente_id, conversa_direta_id, grupo_id, mensagem, tipo_mensagem FROM mensagens WHERE id = ? LIMIT 1", [id]);
        if (!m) return res.status(404).json({ error: "Mensagem não encontrada." });
        const limite = conferirLimite(Number(req.user.id), m.id);
        if (limite) return res.status(429).json({ error: limite });
        const io = req.app.get("io");
        const eu = Number(req.user.id);
        const [[remet]] = await db.query("SELECT nome FROM usuarios WHERE id = ?", [m.remetente_id]);
        // quem pediu atenção (pode não ser quem escreveu a mensagem, ex.: num grupo)
        const base = { id: m.id, remetente_id: m.remetente_id, remetente_nome: remet?.nome || "", preview: resumo(m), avisado_por_id: eu, avisado_por: String(req.user.nome || "") };
        let destinos = [];
        if (m.conversa_direta_id) {
            const [[c]] = await db.query("SELECT usuario1_id, usuario2_id FROM conversas_diretas WHERE id = ?", [m.conversa_direta_id]);
            if (!c || ![Number(c.usuario1_id), Number(c.usuario2_id)].includes(eu)) return res.status(403).json({ error: "Conversa de outra pessoa." });
            const outro = Number(c.usuario1_id) === eu ? Number(c.usuario2_id) : Number(c.usuario1_id);
            destinos = [outro];
            for (const d of destinos) io?.to(`user_${d}`).emit("reaviso_mensagem", { ...base, tipo: "direta" });
        } else if (m.grupo_id) {
            const [membros] = await db.query("SELECT usuario_id FROM grupo_membros WHERE grupo_id = ?", [m.grupo_id]);
            if (!membros.some((x) => Number(x.usuario_id) === eu)) return res.status(403).json({ error: "Você não é do grupo." });
            const [[g]] = await db.query("SELECT nome FROM grupos WHERE id = ?", [m.grupo_id]);
            destinos = membros.map((x) => Number(x.usuario_id)).filter((u) => u !== eu);
            for (const d of destinos) io?.to(`user_${d}`).emit("reaviso_mensagem", { ...base, tipo: "grupo", grupo_id: m.grupo_id, grupo_nome: g?.nome || "" });
        } else return res.status(400).json({ error: "Tipo de mensagem não suportado." });
        registrarUso(eu, m.id);
        console.log(`[REAVISO] ${req.user.nome} reavisou a mensagem ${m.id} para ${destinos.length} pessoa(s).`);
        res.json({ ok: true, pessoas: destinos.length });
    } catch (e) {
        console.error("[REAVISO]", e.message);
        res.status(500).json({ error: "Não foi possível reavisar." });
    }
});

export default router;
