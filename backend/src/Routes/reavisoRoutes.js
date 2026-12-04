// Reavisar: o Lucas faz a notificação de uma mensagem aparecer de novo, com som mais alto, para quem a recebeu.
// Montado em /api/reaviso. Só o Lucas (mesma regra de nome usada no Acervo, REAVISO_USUARIOS, padrão "lucas").
import { Router } from "express";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { primeiroNome } from "../services/funcoesService.js";

const router = Router();
router.use(authMiddleware);

const permitidos = () => String(process.env.REAVISO_USUARIOS || "lucas").split(",").map((s) => primeiroNome(s)).filter(Boolean);
const podeReavisar = (user) => permitidos().includes(primeiroNome(user?.nome));

const resumo = (m) => {
    const t = String(m.tipo_mensagem || "texto");
    if (t === "imagem") return "Imagem";
    if (t === "audio") return "Áudio";
    if (t === "arquivo") return "Arquivo";
    if (t === "sticker") return "Figurinha";
    return String(m.mensagem || "").replace(/<[^>]*>/g, "").slice(0, 200);
};

router.get("/pode", (req, res) => res.json({ pode: podeReavisar(req.user) }));

router.post("/mensagem/:id", async (req, res) => {
    try {
        if (!podeReavisar(req.user)) return res.status(403).json({ error: "Recurso restrito." });
        const id = /^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : null;
        if (!id) return res.status(400).json({ error: "Mensagem inválida." });
        const [[m]] = await db.query(
            "SELECT id, remetente_id, conversa_direta_id, grupo_id, mensagem, tipo_mensagem FROM mensagens WHERE id = ? LIMIT 1", [id]);
        if (!m) return res.status(404).json({ error: "Mensagem não encontrada." });
        const io = req.app.get("io");
        const eu = Number(req.user.id);
        const [[remet]] = await db.query("SELECT nome FROM usuarios WHERE id = ?", [m.remetente_id]);
        const base = { id: m.id, remetente_id: m.remetente_id, remetente_nome: remet?.nome || "", preview: resumo(m) };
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
        console.log(`[REAVISO] ${req.user.nome} reavisou a mensagem ${m.id} para ${destinos.length} pessoa(s).`);
        res.json({ ok: true, pessoas: destinos.length });
    } catch (e) {
        console.error("[REAVISO]", e.message);
        res.status(500).json({ error: "Não foi possível reavisar." });
    }
});

export default router;
