import test from "node:test";
import assert from "node:assert/strict";
import { criarServicoFichaExtras, faturasEmAberto, juntarToques, telefoneDoCliente } from "./fichaExtrasService.js";

const AGORA = Date.parse("2026-12-30T15:00:00Z");
const titulo = (x) => ({ id: 1, clienteContrato: 3005, status: "aberto", valor: 99.9, valorCorrigido: 99.9, dataVencimento: "2027-01-10", dataCancelamento: "", codigoPix: "000201X", linhaDigitavel: "123", link: "https://sgp/boleto/1", link_cobranca: "https://sgp/public/1", ...x });
const config = () => ({ baseUrl: "https://sgp", username: "u", password: "p" });

test("faturas: só as em aberto deste contrato, da mais antiga para a mais nova", () => {
    const r = faturasEmAberto([
        titulo({ id: 1 }), titulo({ id: 2, dataVencimento: "2026-12-10", valorCorrigido: 104.5 }), titulo({ id: 3, status: "pago" }), titulo({ id: 4, status: "cancelado" }),
        titulo({ id: 5, clienteContrato: 9999 }), titulo({ id: 6, link: "javascript:alert(1)", link_cobranca: "", codigoPix: "", linhaDigitavel: "", dataVencimento: "2027-02-10" }),
    ], "3005", "2026-12-30");
    assert.deepEqual(r.map((f) => [f.id, f.vencida, f.valor]), [["2", true, 104.5], ["1", false, 99.9], ["6", false, 99.9]]);
    assert.deepEqual([r[2].pix, r[2].linhaDigitavel, r[2].link], [null, null, null]);
});
test("faturas: consulta pelo contrato, guarda por 1 minuto e recusa contrato inválido", async () => {
    const pedidos = [];
    let relogio = AGORA;
    const s = criarServicoFichaExtras({ db: {}, config, agora: () => relogio, fetchImpl: async (u, o) => { pedidos.push([u, o.body.get("contrato")]); return { ok: true, json: async () => ({ titulos: [titulo()] }) }; } });
    assert.equal((await s.faturas("3005")).total, 1);
    await s.faturas("3005");
    assert.deepEqual(pedidos, [["https://sgp/api/ura/titulos/", "3005"]]);
    relogio += 61_000;
    await s.faturas("3005");
    assert.equal(pedidos.length, 2);
    await assert.rejects(s.faturas("30 05"), { status: 400 });
});
test("telefone: vale com ou sem DDD, mas DDD diferente é outra pessoa", () => {
    const t = ["(24) 99999-1234"];
    for (const n of ["24999991234", "999991234", "0 24 99999-1234", "5524999991234"]) assert.equal(telefoneDoCliente(n, t), true, n);
    for (const n of ["11999991234", "24999991235", "1003", ""]) assert.equal(telefoneDoCliente(n, t), false, n);
});

const montar = (extra = {}) => {
    const db = { query: async (q) => {
        if (/FROM telefone_cliente/.test(q)) return [[]];
        if (/FROM phone_calls/.test(q)) return [[
            { id: 1, direcao: "in", numero: "999991234", resultado: "atendida", duracao_seg: 90, inicio: new Date("2026-12-29T18:00:00Z"), nome: "Ana" },
            { id: 2, direcao: "in", numero: "11999991234", resultado: "atendida", duracao_seg: 10, inicio: new Date("2026-12-29T19:00:00Z"), nome: "Bia" },
        ]];
        if (/FROM ficha_recados/.test(q)) return [[{ id: 3, texto: "vê o sinal", criado_em: new Date("2026-12-29T18:10:00Z"), de: "Ana", para: "Ed, Rafa", pessoas: 2 }]];
        if (/FROM audit_logs/.test(q)) return [[{ id: 4, acao: "ROTEADOR.WIFI_SENHA_PEDIDA", usuario_nome: "Ana", metadata: '{"tarefa":"x"}', created_at: new Date("2026-12-29T18:05:00Z") }]];
        return [[]];
    } };
    return criarServicoFichaExtras({ db, agora: () => AGORA, preparar: async () => {}, consultarContratos: async () => [{ contratoId: 3005, telefones: ["24999991234"] }],
        trocasDoSite: async () => [{ id: "a", contrato: "3005", quando: "2026-12-28T10:00:00Z", porEquipe: null }, { id: "b", contrato: "3005", quando: "2026-12-29T18:05:00Z", porEquipe: "Ana" }, { id: "c", contrato: "1", quando: "2026-12-28T10:00:00Z" }], ...extra });
};
test("linha do tempo: junta tudo em ordem, sem ligação de outro DDD nem troca repetida", async () => {
    const r = await montar().linhaDoTempo(1, "3005");
    assert.deepEqual(r.itens.map((i) => i.id), ["rec-3", "wifi-4", "lig-1", "site-a"]);
    assert.deepEqual([r.itens[2].quem, r.itens[2].duracaoSeg, r.itens[0].para], ["Ana", 90, "Ed, Rafa"]);
    assert.deepEqual(r.faltou, []);
});
test("linha do tempo: fonte fora do ar é avisada e não esconde o resto", async () => {
    const r = await montar({ trocasDoSite: async () => { throw new Error("fora"); }, consultarContratos: async () => { throw new Error("fora"); } }).linhaDoTempo(1, "3005");
    assert.deepEqual(r.itens.map((i) => i.id), ["rec-3", "wifi-4"]);
    assert.deepEqual(r.faltou, ["ligações", "trocas de Wi-Fi do cliente"]);
});
test("anotação: cria, muda e não passa por cima da mudança de outra pessoa", async () => {
    let linha = null;
    const db = { query: async (q, p) => {
        if (/^INSERT/.test(q)) { if (linha) return [{ affectedRows: 0 }]; linha = { texto: p[2], versao: 1 }; return [{ affectedRows: 1 }]; }
        if (/^UPDATE/.test(q)) { if (linha?.versao !== p[4]) return [{ affectedRows: 0 }]; linha = { texto: p[0], versao: linha.versao + 1 }; return [{ affectedRows: 1 }]; }
        if (/^SELECT/.test(q)) return [linha ? [{ ...linha, nome: "Ana", atualizado_em: new Date(AGORA) }] : []];
        return [{}];
    } };
    const s = criarServicoFichaExtras({ db, preparar: async () => {} });
    const ana = { id: 1, empresa_id: 1 };
    assert.deepEqual(await s.anotacao(1, "3005"), { texto: "", versao: 0, autor: "", em: null });
    assert.equal((await s.anotar(ana, "3005", { texto: "  cachorro\n bravo ", versao: 0 })).texto, "cachorro bravo");
    await assert.rejects(s.anotar(ana, "3005", { texto: "outro", versao: 0 }), { status: 409 });
    assert.equal((await s.anotar(ana, "3005", { texto: "", versao: 1 })).versao, 2);
    await assert.rejects(s.anotar(ana, "3005", { texto: "velho", versao: 1 }), { status: 409 });
    await assert.rejects(s.anotar(ana, "3005", { texto: "a".repeat(301), versao: 2 }), { status: 400 });
});
test("ligação que tocou em vários ramais aparece uma vez só", () => {
    const l = (h, resultado, quem, direcao = "in") => ({ em: `2026-12-29T${h}.000Z`, resultado, quem, direcao });
    const r = juntarToques([l("18:00:00", "nao_atendida", "Ed"), l("18:00:05", "atendida", "Ana"), l("18:00:02", "nao_perturbe", "Bia"),
        l("19:00:00", "nao_atendida", "Ed"), l("19:00:01", "rejeitada", "Ana"), l("20:00:00", "nao_atendida", "Ed"), l("20:00:10", "nao_atendida", "Ed", "out")]);
    assert.deepEqual(r.map((x) => [x.em.slice(11, 13), x.direcao, x.resultado, x.quem]), [["18", "in", "atendida", "Ana"], ["19", "in", "nao_atendida", ""], ["20", "in", "nao_atendida", "Ed"], ["20", "out", "nao_atendida", "Ed"]]);
});
