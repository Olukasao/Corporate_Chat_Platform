import express, { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import db from "../db/db.js";
import { getJwtSecret } from "../config/authSecrets.js";
import { criarPasse, lerPasse, lerTokenGrafana, listarPaineis, permitido, repassar } from "../services/grafanaService.js";
import { usuarioPodeVerRedeOlt } from "./oltRoutes.js";

// Lista dos painéis + endereço com o passe da pessoa. Mesma permissão da tela Rede.
const router = Router();
router.get("/integrations/monitoramento", authMiddleware, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        if (!(await usuarioPodeVerRedeOlt(req.user))) return res.status(403).json({ error: "Você não possui permissão para ver o monitoramento." });
        if (!lerTokenGrafana()) return res.json({ configurado: false, base: "", grupos: [] });
        return res.json({ configurado: true, base: `/monitoramento/${criarPasse(req.user.id, getJwtSecret())}`, grupos: await listarPaineis() });
    } catch (erro) {
        console.error("[monitoramento]", erro?.message);
        return res.status(502).json({ error: "O Grafana não respondeu agora." });
    }
});
export default router;

// Permissão conferida de novo a cada minuto: quem perde o acesso para de ver, mesmo com o passe na mão.
const permissoes = new Map();
async function aindaPode(id) {
    const guardada = permissoes.get(id);
    if (guardada && Date.now() < guardada.ate) return guardada.valor;
    const valor = (async () => {
        const [rows] = await db.query("SELECT u.id, u.nome, u.email, u.empresa_id, u.setor_id, s.nome AS setor_nome, u.perfil FROM usuarios u LEFT JOIN setores s ON s.id = u.setor_id WHERE u.id = ? AND u.deletado_em IS NULL LIMIT 1", [id]);
        return Boolean(rows[0] && (await usuarioPodeVerRedeOlt(rows[0])));
    })();
    permissoes.set(id, { ate: Date.now() + 60_000, valor });
    valor.catch(() => permissoes.delete(id));
    return valor;
}

/** Registrar ANTES do CORS, do helmet e dos leitores de corpo do chat: a página do Grafana tem as regras dela. */
export function registrarMonitoramento(app) {
    app.use("/monitoramento/:passe", express.raw({ type: () => true, limit: "2mb" }), async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const id = lerPasse(req.params.passe, getJwtSecret());
            if (!id || !(await aindaPode(id))) return res.status(403).type("text/plain; charset=utf-8").send("Acesso vencido. Abra a aba Monitoramento de novo.");
            if (req.path === "/api/frontend-metrics") return res.status(204).end(); // estatística de uso do próprio Grafana
            if (!permitido(req.method, req.path, req.body)) return res.status(403).json({ message: "Somente leitura." });
            return await repassar(req, res, { caminho: req.url, base: req.baseUrl, corpo: req.body });
        } catch (erro) {
            if (erro?.name === "AbortError") return res.headersSent ? res.destroy() : res.end();
            console.error("[monitoramento]", erro?.message);
            return res.headersSent ? res.destroy() : res.status(502).type("text/plain; charset=utf-8").send("O Grafana não respondeu agora.");
        }
    });
}
