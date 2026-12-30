// Cartão do cliente na ligação do softphone. Montado em /api/clientes/ligacao.
import { Router } from "express";
import authMiddleware from "../middlewares/middleware.js";
import { criarServicoClienteLigacao } from "../services/clienteLigacaoService.js";
import { criarServicoDiagnostico } from "../services/diagnosticoClienteService.js";
import { criarServicoRisco } from "../services/riscoCancelamentoService.js";
import { estabilidadeDoContrato } from "../services/oltInsightsService.js";
import { servicoRoteadorStaff } from "../services/roteadorStaffService.js";
import { avisoQuedaDoCliente } from "../services/quedaClienteService.js";
import { criarServicoFichaRecados, MODULOS_FICHA, podeAbrirFicha } from "../services/fichaRecadosService.js";
import { criarServicoFichaExtras } from "../services/fichaExtrasService.js";

/** Módulos de quem atende cliente: qualquer um deles libera a busca da ficha. */
export const MODULOS_BUSCA_CLIENTE = MODULOS_FICHA;

export function criarRotasClienteLigacao({
    auth = authMiddleware,
    servico = criarServicoClienteLigacao(),
    diagnostico = criarServicoDiagnostico({ ligacao: servico, olt: { estabilidadeDoContrato }, roteador: servicoRoteadorStaff }),
    risco = criarServicoRisco({ diagnostico }),
    podeBuscar = podeAbrirFicha,
    recados = criarServicoFichaRecados(),
    extras = criarServicoFichaExtras(),
    avisoQueda = avisoQuedaDoCliente,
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

    // Ficha do cliente em 1 clique (busca por contrato, CPF/CNPJ ou telefone): só para quem atende cliente.
    router.get("/busca", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            if (!(await podeBuscar(req.user))) return res.status(403).json({ error: "Sua função não tem acesso à busca de clientes." });
            res.json(await servico.buscar(req.user.empresa_id, String(req.query.q || "").slice(0, 40)));
        } catch (e) { falha(res, e, "Não foi possível buscar o cliente agora."); }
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

    // Há queda na rede atingindo este cliente, ou perto dele? Quem atende vê sem precisar de acesso à aba Rede (só a situação da área).
    router.get("/queda/contrato/:contrato", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json({ aviso: await avisoQueda(String(req.params.contrato).replace(/\D/g, "").slice(0, 20), String(req.query.bairro || "").slice(0, 80)) });
        } catch (e) { falha(res, e, "Não foi possível conferir a rede agora."); }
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

    // "Enviar para alguém": recado curto com a ficha do cliente, para uma pessoa ou um setor.
    router.get("/recados/destinos", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            if (!(await podeBuscar(req.user))) return res.status(403).json({ error: "Sua função não tem acesso à ficha do cliente." });
            res.json(await recados.destinos(req.user.empresa_id, req.user.id));
        } catch (e) { falha(res, e, "Não foi possível carregar a equipe agora."); }
    });
    router.post("/recados", async (req, res) => {
        try {
            if (!(await podeBuscar(req.user))) return res.status(403).json({ error: "Sua função não tem acesso à ficha do cliente." });
            res.json(await recados.enviar(req.user, req.body, req.app?.get?.("io")));
        } catch (e) { falha(res, e, "Não foi possível enviar o recado agora."); }
    });
    router.get("/recados/pendentes", async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            res.json({ itens: await recados.pendentes(req.user) });
        } catch (e) { falha(res, e, "Não foi possível carregar os recados."); }
    });
    router.post("/recados/:id/visto", async (req, res) => {
        try {
            await recados.visto(req.user, req.params.id);
            res.json({ ok: true });
        } catch (e) { falha(res, e, "Não foi possível marcar o recado."); }
    });

    // Segunda via, linha do tempo do contato e anotação da equipe: só para quem atende cliente.
    const daFicha = (metodo, caminho, padrao, fazer) => router[metodo](caminho, async (req, res) => {
        try {
            res.setHeader("Cache-Control", "no-store");
            if (!(await podeBuscar(req.user))) return res.status(403).json({ error: "Sua função não tem acesso à ficha do cliente." });
            res.json(await fazer(req));
        } catch (e) { falha(res, e, padrao); }
    });
    daFicha("get", "/faturas/contrato/:contrato", "Não foi possível buscar as faturas agora.", (req) => extras.faturas(req.params.contrato));
    daFicha("get", "/linha-do-tempo/contrato/:contrato", "Não foi possível carregar o histórico agora.", (req) => extras.linhaDoTempo(req.user.empresa_id, req.params.contrato));
    daFicha("get", "/anotacao/contrato/:contrato", "Não foi possível carregar a anotação agora.", (req) => extras.anotacao(req.user.empresa_id, req.params.contrato));
    daFicha("put", "/anotacao/contrato/:contrato", "Não foi possível salvar a anotação agora.", (req) => extras.anotar(req.user, req.params.contrato, req.body));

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
