// "Clientes em atraso" no Workspace. Montado em /api/cobranca. Só para quem tem o módulo "cobranca"
// (fechado: administradores ou setores marcados em Admin > Funções).
import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { criarServicoInadimplencia, ErroInadimplencia } from "../services/inadimplenciaService.js";
import { usuarioTemModulo } from "../services/funcoesService.js";

export function criarRotasCobranca({ auth = authMiddleware, servico = criarServicoInadimplencia(), temModulo = usuarioTemModulo } = {}) {
    const router = Router();
    router.use(auth);
    router.use(async (req, res, next) => {
        try {
            if (!(await temModulo(req.user, "cobranca"))) return res.status(403).json({ error: "Sem acesso a Clientes em atraso." });
            res.setHeader("Cache-Control", "no-store");
            next();
        } catch (e) { next(e); }
    });

    const responder = (forcar) => (req, res) => {
        try {
            const r = servico.consultar({ forcar });
            if (forcar) console.log(`[cobranca] atualização pedida por ${req.user?.id ?? "?"}`);
            res.json({ configurado: true, ...r });
        } catch (e) {
            if (e instanceof ErroInadimplencia) return res.status(e.status).json({ error: e.message });
            console.error("[cobranca] falha inesperada:", e?.message);
            res.status(500).json({ error: "Não foi possível carregar os clientes em atraso." });
        }
    };

    router.get("/inadimplencia", responder(false));
    router.post("/inadimplencia/atualizar", responder(true));
    return router;
}

export default criarRotasCobranca();
