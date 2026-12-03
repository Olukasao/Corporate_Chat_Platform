// Dados do site para a aba Marketing do Workspace. Montado em /api/marketing.
import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { criarServicoMarketing, ErroMarketing } from "../services/marketingSiteService.js";
import { usuarioTemModulo } from "../services/funcoesService.js";

export function criarRotasMarketing({ auth = authMiddleware, servico = criarServicoMarketing(), temModulo = usuarioTemModulo } = {}) {
    const router = Router();
    router.use(auth);

    router.get("/site/resumo", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(await servico.resumo(req.query));
        } catch (e) {
            if (e instanceof ErroMarketing) return res.status(e.status).json({ error: e.message });
            console.error("[marketing] falha inesperada:", e?.message);
            res.status(500).json({ error: "Não foi possível carregar os dados do site." });
        }
    });

    router.get("/wifi/detalhe", async (req, res) => {
        try {
            // traz o nome abreviado de quem se cadastrou: só para quem tem a área Marketing
            if (!(await temModulo(req.user, "marketing"))) return res.status(403).json({ error: "Sem acesso à área Marketing." });
            res.setHeader("Cache-Control", "no-store");
            res.json(await servico.wifiDetalhe(req.query));
        } catch (e) {
            if (e instanceof ErroMarketing) return res.status(e.status).json({ error: e.message });
            console.error("[marketing] wifi/detalhe falhou:", e?.message);
            res.status(500).json({ error: "Não foi possível carregar os dados do Wi-Fi público." });
        }
    });

    router.get("/wifi/ofertas", async (req, res) => {
        try {
            if (!(await temModulo(req.user, "marketing"))) return res.status(403).json({ error: "Sem acesso à área Marketing." });
            res.setHeader("Cache-Control", "no-store");
            res.json(await servico.wifiOfertas());
        } catch (e) {
            if (e instanceof ErroMarketing) return res.status(e.status).json({ error: e.message });
            console.error("[marketing] wifi/ofertas falhou:", e?.message);
            res.status(500).json({ error: "Não foi possível carregar a lista." });
        }
    });

    router.get("/site/status", (req, res) => {
        res.json({ configurado: servico.configurado() });
    });

    return router;
}

export default criarRotasMarketing();
