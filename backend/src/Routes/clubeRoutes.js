// Painel do Clube de Vantagens no Workspace. Montado em /api/clube. Só para quem tem a área Marketing.
import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { criarServicoClube, ErroClube } from "../services/clubeSiteService.js";
import { usuarioTemModulo } from "../services/funcoesService.js";

export function criarRotasClube({ auth = authMiddleware, servico = criarServicoClube(), temModulo = usuarioTemModulo } = {}) {
    const router = Router();
    router.use(auth);

    const responder = (fn, falha) => async (req, res) => {
        try {
            if (!(await temModulo(req.user, "marketing"))) return res.status(403).json({ error: "Sem acesso à área Marketing." });
            res.setHeader("Cache-Control", "no-store");
            res.json(await fn(req));
        } catch (e) {
            if (e instanceof ErroClube) return res.status(e.status).json({ error: e.message });
            console.error("[clube] falha inesperada:", e?.message);
            res.status(500).json({ error: falha });
        }
    };

    router.get("/status", (req, res) => res.json({ configurado: servico.configurado() }));
    router.get("/painel", responder(() => servico.painel(), "Não foi possível carregar o painel do Clube."));
    router.post(
        "/indicacoes/confirmar",
        responder(async (req) => {
            const r = await servico.confirmarIndicacao(req.body?.protocolo, req.body?.contrato);
            console.log(`[clube] indicação confirmada por ${req.user?.id ?? "?"} (pedido ${String(req.body?.protocolo || "").slice(0, 40)})`);
            return r;
        }, "Não foi possível confirmar a indicação."),
    );

    // Sorteios, prêmios e ganhadores (Admin do Clube no Workspace). Mesma regra: só área Marketing.
    router.get("/admin/painel", responder((req) => servico.admin("GET", req.query?.arquivadas === "1" ? "/painel?arquivadas=1" : "/painel", null, req.user?.nome), "Não foi possível carregar os sorteios."));
    router.get("/admin/campanhas/:id/regulamento", responder((req) => servico.admin("GET", `/campanhas/${String(req.params.id)}/regulamento`, null, req.user?.nome), "Não foi possível carregar o regulamento."));
    router.post(/^\/admin(\/.+)$/, responder((req) => servico.admin("POST", req.params[0], req.body, req.user?.nome), "Não foi possível concluir agora."));
    return router;
}

export default criarRotasClube();
