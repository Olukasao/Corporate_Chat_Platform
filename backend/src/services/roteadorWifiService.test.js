import test from "node:test";
import assert from "node:assert/strict";
import { criarServicoRoteadorWifi, gerarSenha, problemaNaSenha, resumirTarefa } from "./roteadorWifiService.js";

const ID = "8b9177c6-def4-4aef-89c0-a8519ffa6c22";
const TOKEN = "s".repeat(40);

function montar({ resposta = { status: 202, corpo: { job: { id: ID, tipo: "senha", estado: "pending" } } }, env = { ROUTER_WIFI_STAFF_TOKEN: TOKEN } } = {}) {
    const chamadas = [];
    const auditorias = [];
    const servico = criarServicoRoteadorWifi({
        env,
        fetchImpl: async (url, opcoes) => {
            chamadas.push({ url, opcoes, corpo: opcoes.body ? JSON.parse(opcoes.body) : null });
            const r = typeof resposta === "function" ? resposta(url) : resposta;
            return { ok: r.status < 300, status: r.status, json: async () => r.corpo };
        },
        auditar: (a) => void auditorias.push(a),
        leitura: { ler: async () => ({ estado: "ok", vendor: "Huawei", model: "EG8145V5", redes: ["2.4", "5"], podeTrocar: true, nomes: {} }) },
    });
    return { servico, chamadas, auditorias };
}
const ana = { id: 7, nome: "Ana Souza" };

test("senha gerada segue as regras da Central", () => {
    for (let i = 0; i < 200; i++) assert.equal(problemaNaSenha(gerarSenha()), null);
    assert.match(problemaNaSenha("Casanova2026"), /especial/);
    assert.match(problemaNaSenha("casa#2026"), /maiúscula/);
    assert.match(problemaNaSenha("Ação#20266"), /acento/);
});

test("troca de senha: manda à Central com o token da equipe e registra sem a senha", async () => {
    const { servico, chamadas, auditorias } = montar();
    const r = await servico.trocarSenha(ana, "3005", "Casa-Nova#2026");
    assert.equal(r.tarefa.id, ID);
    assert.equal(chamadas[0].url, "https://acessanet.com.br/api/integracoes/wifi/equipe/senha");
    assert.equal(chamadas[0].opcoes.headers.Authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(chamadas[0].corpo, { contrato: "3005", senha: "Casa-Nova#2026", por: "Ana Souza" });
    assert.equal(auditorias[0].acao, "roteador.wifi_senha_pedida");
    assert.ok(!JSON.stringify(auditorias).includes("Casa-Nova"));
});

test("recusa contrato ou senha ruins sem chamar a Central; sem token = desligado", async () => {
    const { servico, chamadas } = montar();
    await assert.rejects(servico.trocarSenha(ana, "30 05", "Casa-Nova#2026"), /Contrato inválido/);
    await assert.rejects(servico.trocarSenha(ana, "3005", "fraca"), (e) => e.status === 422);
    assert.equal(chamadas.length, 0);
    const off = montar({ env: {} });
    await assert.rejects(off.servico.trocarSenha(ana, "3005", "Casa-Nova#2026"), (e) => e.status === 503 && /não está ligada/.test(e.message));
});

test("erros da Central viram mensagem para a tela (409 troca em andamento, 401 = T.I.)", async () => {
    const ocupado = montar({ resposta: { status: 409, corpo: { error: { code: "WIFI_CHANGE_IN_PROGRESS", message: "Já existe uma alteração em andamento neste roteador. Aguarde terminar." } } } });
    await assert.rejects(ocupado.servico.trocarSenha(ana, "3005", "Casa-Nova#2026"), (e) => e.status === 409 && /andamento/.test(e.message));
    assert.equal(ocupado.auditorias[0].acao, "roteador.wifi_senha_negada");
    const token = montar({ resposta: { status: 401, corpo: { error: { message: "Token" } } } });
    await assert.rejects(token.servico.trocarSenha(ana, "3005", "Casa-Nova#2026"), (e) => e.status === 503 && /T\.I\./.test(e.message));
});

test("limite por pessoa: 6 trocas em 10 minutos", async () => {
    const { servico } = montar();
    for (let i = 0; i < 6; i++) await servico.trocarSenha(ana, "3005", "Casa-Nova#2026");
    await assert.rejects(servico.trocarSenha(ana, "3005", "Casa-Nova#2026"), (e) => e.status === 429);
    await servico.trocarSenha({ id: 8, nome: "Outro" }, "3005", "Casa-Nova#2026");
});

test("acompanhar e responder se o cliente conectou: só id válido", async () => {
    const { servico, chamadas, auditorias } = montar({ resposta: { status: 200, corpo: { job: { id: ID, terminou: true, chamado: "261221000001", senha: "vazou?" }, ticketOpened: true } } });
    await assert.rejects(servico.tarefa("../../admin"), /inválido/);
    const t = await servico.tarefa(ID);
    assert.equal(t.tarefa.terminou, true);
    assert.ok(!("senha" in t.tarefa)); // a tela só recebe os campos conhecidos
    const c = await servico.conectou(ana, ID, false, { contrato: "3005" });
    assert.equal(c.chamadoAberto, true);
    assert.equal(chamadas.at(-1).url, `https://acessanet.com.br/api/integracoes/wifi/equipe/tarefas/${ID}/conectou`);
    assert.deepEqual(chamadas.at(-1).corpo, { conectou: false });
    assert.equal(auditorias.at(-1).acao, "roteador.wifi_cliente_conectou");
    await assert.rejects(servico.conectou(ana, ID, "sim"), /sim ou não/);
});

test("situação do roteador: diz se troca sozinho e se a função está ligada", async () => {
    const { servico } = montar();
    assert.deepEqual(await servico.situacao("3005"), { contrato: "3005", ligado: true, estado: "ok", vendor: "Huawei", model: "EG8145V5", redes: ["2.4", "5"], podeTrocar: true, nomes: {} });
    assert.equal(resumirTarefa({ tipo: "nome" }).tipo, "nome");
});
