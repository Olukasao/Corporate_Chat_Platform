import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { usuarioTemModulo } from "../services/funcoesService.js";
import { situacaoZabbix } from "../services/zabbixService.js";
import { usuarioPodeVerRedeOlt } from "./oltRoutes.js";

// Temperatura dos POPs e PONs com problema (última leitura do monitor). Quem usa a Agenda também lê: a Sugestão de visitas depende disso.
const router = Router();
router.get("/integrations/zabbix/situacao", authMiddleware, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        if (!(await usuarioPodeVerRedeOlt(req.user)) && !(await usuarioTemModulo(req.user, "agenda"))) {
            return res.status(403).json({ error: "Você não possui permissão para ver a situação da rede." });
        }
        return res.json(situacaoZabbix());
    } catch {
        return res.status(500).json({ error: "Não foi possível validar a permissão." });
    }
});
export default router;
