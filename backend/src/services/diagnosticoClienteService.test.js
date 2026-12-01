import test from "node:test";
import assert from "node:assert/strict";
import { montarAchados, resumirDiagnostico, pontuarRisco, criarServicoDiagnostico } from "./diagnosticoClienteService.js";
import { criarServicoRisco } from "./riscoCancelamentoService.js";
import { normalizarLeitura } from "./roteadorStaffService.js";

const clienteOk = { situacao: "Ativo", conexao: { online: true, sinalOnuDbm: -20, sinalOltDbm: -22 }, financeiro: { emAberto: 0 }, historico: { abertos: 0, ultimos30Dias: 0 } };
const eq = (extra = {}) => ({ equipamentos: [{ sinal: "ok", quedas24h: 0, quedas7d: 0, ...extra }] });

test("cliente saudável: sem falha técnica", () => {
    const achados = montarAchados({ cliente: clienteOk, estabilidade: eq() });
    const r = resumirDiagnostico(achados);
    assert.equal(r.nivel, "ok");
    assert.match(r.frase, /normais/);
});

test("offline com sinal crítico e quedas: manda abrir visita técnica", () => {
    const cliente = { ...clienteOk, conexao: { online: false, sinalOnuDbm: -30 } };
    const achados = montarAchados({ cliente, estabilidade: eq({ quedas24h: 4, quedas7d: 6 }) });
    assert.equal(achados[0].gravidade, "critico");
    const r = resumirDiagnostico(achados);
    assert.equal(r.nivel, "critico");
    assert.match(r.acao, /visita técnica/i);
});

test("contrato suspenso: causa financeira, não abre visita e não acusa offline como defeito", () => {
    const cliente = { ...clienteOk, situacao: "Suspenso", conexao: { online: false }, financeiro: { emAberto: 120 } };
    const achados = montarAchados({ cliente, estabilidade: null });
    assert.equal(achados.find((a) => a.id === "offline").gravidade, "info");
    const r = resumirDiagnostico(achados);
    assert.match(r.frase, /suspenso/i);
    assert.match(r.acao, /Não abra visita/);
});

test("fibra normal mas roteador não respondeu: culpa o roteador", () => {
    const achados = montarAchados({ cliente: clienteOk, estabilidade: eq(), roteador: { estado: "inacessivel" } });
    assert.match(resumirDiagnostico(achados).frase, /roteador/i);
});

test("risco alto exige problema em duas frentes", () => {
    const soFatura = pontuarRisco({ cliente: { ...clienteOk, financeiro: { emAberto: 90 } }, estabilidade: eq() });
    assert.equal(soFatura.nivel, "baixo");
    const padrao = pontuarRisco({
        cliente: { ...clienteOk, financeiro: { emAberto: 90 }, historico: { abertos: 1, ultimos30Dias: 3 }, mediaAvaliacoes: { media: 2 } },
        estabilidade: eq({ quedas24h: 4 }),
    });
    assert.equal(padrao.nivel, "alto");
    assert.ok(padrao.frentes.length >= 3);
    assert.ok(padrao.motivos.some((m) => /quedas/.test(m)) && padrao.motivos.some((m) => /fatura/.test(m)));
});

test("contrato cancelado não entra em risco", () => {
    assert.equal(pontuarRisco({ cliente: { ...clienteOk, situacao: "Cancelado", financeiro: { emAberto: 500 } } }).nivel, "baixo");
});

test("normalizarLeitura aceita só estados conhecidos", () => {
    assert.deepEqual(normalizarLeitura({ estado: "inacessivel" }), { estado: "inacessivel" });
    assert.equal(normalizarLeitura({ estado: "xpto" }).estado, "nao_consultado");
    assert.equal(normalizarLeitura({ estado: "ok", vendor: "Huawei", model: "EG8145V5", redes: ["2.4GHz", "5GHz"] }).redes.length, 2);
});

test("diagnóstico: busca ficha e OLT; roteador só quando pedido", async () => {
    let leituras = 0;
    const servico = criarServicoDiagnostico({
        ligacao: { porContrato: async () => ({ encontrado: true, cliente: { nome: "Fulano", plano: "500M", ...clienteOk } }) },
        olt: { estabilidadeDoContrato: async () => eq() },
        roteador: { ler: async () => { leituras += 1; return { estado: "ok", vendor: "Huawei", model: "X", redes: ["2.4GHz"] }; } },
    });
    const sem = await servico.diagnosticar(1, "123");
    assert.equal(sem.fontes.roteador, "nao_consultado");
    assert.equal(leituras, 0);
    const com = await servico.diagnosticar(1, "123", { comRoteador: true });
    assert.equal(com.fontes.roteador, "ok");
    assert.equal(leituras, 1);
    await assert.rejects(() => servico.diagnosticar(1, "abc"), { status: 400 });
});

test("lista de risco: candidatos de quedas e avaliação ruim, só médio/alto, ordenada", async () => {
    const riscos = { 1: { nivel: "alto", pontos: 80 }, 2: { nivel: "baixo", pontos: 5 }, 3: { nivel: "medio", pontos: 40 } };
    const lista = criarServicoRisco({
        diagnostico: { risco: async (_e, c) => ({ contrato: c, nome: `C${c}`, motivos: [], ...riscos[c] }) },
        instaveis: async () => ({ clientes: [{ contrato: "1" }, { contrato: "2" }] }),
        avaliacoes: { listar: async () => ({ itens: [{ contrato: "3", nota: 1 }, { contrato: "2", nota: 5 }] }) },
    });
    const primeira = lista.listar(1);
    assert.equal(primeira.calculando, true);
    await lista.aguardar(1);
    const r = lista.listar(1);
    assert.deepEqual(r.itens.map((i) => i.contrato), ["1", "3"]);
    assert.equal(r.calculando, false);
});
