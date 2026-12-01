// Cartão do cliente na ligação do softphone. Montado em /api/clientes/ligacao.
import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { criarServicoClienteLigacao } from "../services/clienteLigacaoService.js";
import { criarServicoDiagnostico } from "../services/diagnosticoClienteService.js";
import { criarServicoRisco } from "../services/riscoCancelamentoService.js";
import { estabilidadeDoContrato } from "../services/oltInsightsService.js";
import { servicoRoteadorStaff } from "../services/roteadorStaffService.js";

export function criarRotasClienteLigacao({
    auth = authMiddleware,
    servico = criarServicoClienteLigacao(),
    diagnostico = criarServicoDiagnostico({ ligacao: servico, olt: { estabilidadeDoContrato }, roteador: servicoRoteadorStaff }),
    risco = criarServicoRisco({ diagnostico }),
} = {}) {
    const router = Router();
    router.use(auth);
    const falha = (res, e, padrao) => {
        if (e?.status && e.status < 500) return res.status(e.status).json({ error: e.message });
        console.error("[cliente-ligacao]", e?.message);
        return res.status(500).json({ error: padrao });
    };

    router.get("/", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(await servico.porTelefone(req.user.empresa_id, String(req.query.numero || ""), req.query.ddd ? String(req.query.ddd) : null));
        } catch (e) { falha(res, e, "Não foi possível consultar o cliente agora."); }
    });

    router.get("/contrato/:contrato", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(await servico.porContrato(req.user.empresa_id, req.params.contrato));
        } catch (e) { falha(res, e, "Não foi possível consultar o cliente agora."); }
    });

    // Diagnóstico de 1 clique: sinal, quedas, fatura, chamados e (se disponível) roteador, com uma frase e a ação sugerida.
    router.get("/diagnostico/:contrato", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(await diagnostico.diagnosticar(req.user.empresa_id, req.params.contrato, { comRoteador: req.query.roteador === "1" }));
        } catch (e) { falha(res, e, "Não foi possível diagnosticar o cliente agora."); }
    });

    // Selo de risco de cancelamento no cartão do cliente (sem leitura de roteador, rápido).
    router.get("/risco/contrato/:contrato", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(await diagnostico.risco(req.user.empresa_id, req.params.contrato));
        } catch (e) { falha(res, e, "Não foi possível calcular o risco agora."); }
    });

    // Lista de retenção: clientes com risco médio/alto. O cálculo roda em segundo plano (30 min de validade).
    router.get("/risco", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json(risco.listar(req.user.empresa_id, { forcar: req.query.atualizar === "1" }));
        } catch (e) { falha(res, e, "Não foi possível carregar a lista de risco."); }
    });

    router.put("/vinculo", async (req, res) => {
        try {
            res.json(await servico.vincular(req.user.empresa_id, String(req.body?.numero || ""), String(req.body?.contrato || ""), req.user.id));
        } catch (e) { falha(res, e, "Não foi possível vincular o cliente."); }
    });

    router.delete("/vinculo", async (req, res) => {
        try {
            await servico.desvincular(req.user.empresa_id, String(req.query.numero || ""));
            res.json({ ok: true });
        } catch (e) { falha(res, e, "Não foi possível desfazer o vínculo."); }
    });

    return router;
}

export default criarRotasClienteLigacao();
