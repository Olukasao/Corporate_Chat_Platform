import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { OltCloudError, oltCloudConfigurada } from "../services/oltCloudService.js";
import { lerDataOlt } from "../services/oltInsightsService.js";
import { rompimentoDaPon } from "../services/oltRompimentoService.js";
import { cadastroPendente } from "../services/oltVinculosService.js";
import { usuarioPodeVerRedeOlt } from "./oltRoutes.js";

// Cadastro da OLT Cloud (contratos sem ONU) e trecho provável do rompimento. Somente leitura; só para quem vê a Rede.
const router = Router();
const rota = (fazer) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        if (!(await usuarioPodeVerRedeOlt(req.user))) return res.status(403).json({ error: "Você não possui permissão para ver os incidentes de rede." });
        if (!oltCloudConfigurada()) return res.json({ configurada: false });
        return await fazer(req, res);
    } catch (erro) {
        if (erro instanceof OltCloudError && erro.status !== 503) return res.status(erro.status).json({ error: erro.message });
        console.error("[OLT cadastro] Erro:", erro?.message);
        return res.status(500).json({ error: "Não foi possível consultar a rede agora." });
    }
};

// Os chamados vêm da tela (ela já os lê da Agenda): aqui só servem para procurar a ONU pelo nome e endereço.
router.post("/integrations/olt/cadastro-pendente", authMiddleware, rota(async (req, res) => {
    const chamados = (Array.isArray(req.body?.chamados) ? req.body.chamados : []).slice(0, 500)
        .map((c) => ({ contrato: String(c?.contrato ?? "").slice(0, 20), nome: String(c?.nome ?? "").slice(0, 120), endereco: String(c?.endereco ?? "").slice(0, 200) }))
        .filter((c) => /^\d+$/.test(c.contrato));
    return res.json({ configurada: true, ...(await cadastroPendente(chamados)) });
}));

router.get("/integrations/olt/rompimento", authMiddleware, rota(async (req, res) => {
    const t = (v) => String(v ?? "").trim().slice(0, 60);
    const olt = t(req.query.olt), [slot = "", pon = ""] = t(req.query.slotPon).split("/").map((p) => p.trim());
    const desdeMs = lerDataOlt(t(req.query.desde));
    if (!olt || !/^\d+$/.test(slot) || !/^\d+$/.test(pon) || desdeMs === null) return res.status(400).json({ error: "Informe a OLT, a PON e o início da queda." });
    const r = await rompimentoDaPon({ olt, slot, pon, desdeMs });
    return res.json({ configurada: true, encontrada: Boolean(r), ...(r ?? {}) });
}));

export default router;
