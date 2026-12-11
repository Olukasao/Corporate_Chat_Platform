import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { criarRotasClube } from "../src/Routes/clubeRoutes.js";
import { caminhoAdminPermitido, criarServicoClube } from "../src/services/clubeSiteService.js";

async function subir({ marketing = true, servico }) {
    const app = express();
    app.use(express.json());
    app.use("/api/clube", criarRotasClube({ auth: (req, _res, next) => { req.user = { id: 7, nome: "Fulana Marketing" }; next(); }, servico, temModulo: async () => marketing }));
    const srv = app.listen(0);
    await new Promise((r) => srv.once("listening", r));
    return { base: `http://127.0.0.1:${srv.address().port}/api/clube`, fechar: () => srv.close() };
}

test("lista de caminhos do admin do Clube", () => {
    assert.equal(caminhoAdminPermitido("GET", "/painel"), true);
    assert.equal(caminhoAdminPermitido("GET", "/campanhas/0f8fad5b-d9cb-469f-a165-70867728950e/regulamento"), true);
    assert.equal(caminhoAdminPermitido("GET", "/campanhas/../../outra/regulamento"), false);
    assert.equal(caminhoAdminPermitido("POST", "/acao"), true);
    assert.equal(caminhoAdminPermitido("POST", "/qualquer"), false);
    assert.equal(caminhoAdminPermitido("DELETE", "/acao"), false);
});

test("repassa ação com o nome de quem clicou e recusa quem não é do Marketing", async () => {
    const chamadas = [];
    const fetchImpl = async (url, opcoes) => { chamadas.push({ url, opcoes }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
    const servico = criarServicoClube({ env: { CLUBE_SITE_URL: "http://central", CLUBE_INTERNO_TOKEN: "t".repeat(40) }, fetchImpl });
    const { base, fechar } = await subir({ servico });
    try {
        const r = await fetch(`${base}/admin/acao`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ campaignId: "x", action: "apurar" }) });
        assert.equal(r.status, 200);
        assert.equal(chamadas[0].url, "http://central/api/integracoes/clube/admin/acao");
        assert.equal(chamadas[0].opcoes.headers["x-clube-por"], encodeURIComponent("Fulana Marketing"));
        assert.deepEqual(JSON.parse(chamadas[0].opcoes.body), { campaignId: "x", action: "apurar" });
        const nao = await fetch(`${base}/admin/nao-existe`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        assert.equal(nao.status, 404);
        assert.equal(chamadas.length, 1);
    } finally {
        fechar();
    }
    const outro = await subir({ marketing: false, servico });
    try {
        const r = await fetch(`${outro.base}/admin/painel`);
        assert.equal(r.status, 403);
    } finally {
        outro.fechar();
    }
});
