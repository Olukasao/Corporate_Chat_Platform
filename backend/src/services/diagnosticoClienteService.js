// Diagnóstico de 1 clique e risco de cancelamento do cliente.
// Junta o que a ficha já sabe (SGP: financeiro, chamados, avaliações; OLT: sinal, status, quedas) e, quando houver,
// a leitura do roteador. As regras são fixas e explicáveis: cada achado diz o que viu, e a frase final diz o que fazer.

const GRAVIDADE = { ok: 0, info: 1, atencao: 2, critico: 3 };
const dbm = (v) => (typeof v === "number" ? `${String(v).replace(".", ",")} dBm` : "");
const dinheiro = (v) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const suspenso = (cliente) => /suspen|bloquead|cortad/i.test(String(cliente?.situacao || ""));
const cancelado = (cliente) => /cancel/i.test(String(cliente?.situacao || ""));

/** Pior equipamento da OLT para o contrato (mais quedas, depois sinal pior). */
const piorEquipamento = (estabilidade) => {
    const lista = Array.isArray(estabilidade?.equipamentos) ? estabilidade.equipamentos : [];
    return lista.reduce((a, b) => (!a || (b.quedas24h ?? 0) > (a.quedas24h ?? 0) ? b : a), null);
};

/**
 * Lista de achados (do mais grave ao menos grave). `roteador`: { estado: "ok"|"inacessivel"|"agente_offline"|"nao_suportado"|"nao_consultado", vendor, model }.
 * Cada achado: { id, categoria: "conexao"|"financeiro"|"chamados"|"roteador"|"visita", gravidade, titulo, detalhe }.
 */
export function montarAchados({ cliente = {}, estabilidade = null, roteador = null } = {}) {
    const achados = [];
    const add = (id, categoria, gravidade, titulo, detalhe = "") => achados.push({ id, categoria, gravidade, titulo, detalhe });
    const conexao = cliente.conexao ?? null;
    const eq = piorEquipamento(estabilidade);
    const fin = cliente.financeiro ?? {};
    const hist = cliente.historico ?? null;

    if (cancelado(cliente)) add("cancelado", "financeiro", "info", "Contrato cancelado", "Não há serviço ativo para diagnosticar.");
    else if (suspenso(cliente)) add("suspenso", "financeiro", "critico", "Contrato suspenso", "A internet está cortada pela situação do contrato, não por defeito técnico.");

    if (conexao) {
        if (conexao.online === false) add("offline", "conexao", suspenso(cliente) ? "info" : "critico", "Offline na OLT", conexao.ultimaQueda ? `Última queda: ${conexao.ultimaQueda}.` : "A ONU não está online.");
        else if (conexao.online === true) add("online", "conexao", "ok", "Online na OLT", conexao.onlineDesde ? `Conectado desde ${conexao.onlineDesde}.` : "");
        const onu = conexao.sinalOnuDbm, olt = conexao.sinalOltDbm;
        if ((typeof onu === "number" && onu <= -27) || (typeof olt === "number" && olt <= -30)) add("sinal-critico", "conexao", "critico", `Sinal crítico (${dbm(onu ?? olt)})`, "Fibra, conector ou ONU com perda alta.");
        else if ((typeof onu === "number" && onu <= -25) || (typeof olt === "number" && olt <= -28)) add("sinal-fraco", "conexao", "atencao", `Sinal fraco (${dbm(onu ?? olt)})`, "Perto do limite; pode piorar.");
    } else if (conexao === null && estabilidade === null) {
        add("sem-olt", "conexao", "info", "Sem equipamento encontrado na OLT", "Não achei a ONU deste contrato; confira o cadastro.");
    }

    const q24 = eq?.quedas24h ?? 0, q7 = eq?.quedas7d ?? 0;
    if (q24 >= 3) add("quedas-24h", "conexao", "critico", `${q24} quedas nas últimas 24 h`, "Conexão instável.");
    else if (q7 >= 5) add("quedas-7d", "conexao", "atencao", `${q7} quedas nos últimos 7 dias`, "Instabilidade recorrente.");
    else if (q24 >= 1 || q7 >= 2) add("quedas-poucas", "conexao", "info", `${q7 || q24} queda(s) recente(s)`, "");

    if (!suspenso(cliente) && !cancelado(cliente) && Number(fin.emAberto) > 0) {
        add("fatura", "financeiro", "atencao", `Fatura em aberto (${dinheiro(fin.emAberto)})`, fin.vencimentoDia ? `Vencimento todo dia ${fin.vencimentoDia}.` : "");
    }
    if (Number(fin.promessasMes) > 0) add("promessa", "financeiro", "info", `${fin.promessasMes} promessa(s) de pagamento no mês`, "");

    if (hist) {
        if (hist.abertos > 0) add("chamado-aberto", "chamados", "atencao", `${hist.abertos} chamado(s) aberto(s)`, hist.visitaAgendada ? `Visita em ${hist.visitaAgendada.data}.` : "");
        if (hist.ultimos30Dias >= 3) add("reincidencia", "chamados", "atencao", `${hist.ultimos30Dias} chamados em 30 dias`, hist.assuntoMaisComum ? `Assunto mais comum: ${hist.assuntoMaisComum.tipo}.` : "Cliente voltando a pedir ajuda.");
        if (hist.visitaAgendada && !hist.abertos) add("visita", "visita", "info", "Visita agendada", String(hist.visitaAgendada.data));
    }

    const media = cliente.mediaAvaliacoes?.media;
    if (typeof media === "number" && media <= 3) add("avaliacao", "chamados", media <= 2 ? "atencao" : "info", `Avaliação média ${String(media).replace(".", ",")} de 5`, "O cliente já demonstrou insatisfação.");

    if (roteador?.estado === "inacessivel") add("roteador-inacessivel", "roteador", "atencao", "Roteador não respondeu", "Pode estar desligado, travado ou sem acesso remoto.");
    else if (roteador?.estado === "ok") add("roteador-ok", "roteador", "ok", `Roteador respondeu${roteador.model ? ` (${[roteador.vendor, roteador.model].filter(Boolean).join(" ")})` : ""}`, roteador.redes?.length ? `Redes: ${roteador.redes.join(" e ")}.` : "");
    if (roteador?.estado === "ok" && roteador.sessaoOnline === false && !suspenso(cliente)) add("sessao-caida", "conexao", "atencao", "Sessão do cliente caída", "O SGP não vê a conexão PPPoE ativa, mesmo com o roteador respondendo.");
    else if (roteador?.estado === "ok" && roteador.sessaoOnline === true) add("sessao-ok", "conexao", "ok", "Sessão do cliente ativa", "");
    if (roteador?.estado === "agente_offline") add("roteador-agente", "roteador", "info", "Leitura do roteador indisponível agora", "O agente interno não respondeu.");

    return achados.sort((a, b) => GRAVIDADE[b.gravidade] - GRAVIDADE[a.gravidade]);
}

/** Frase simples com a ação sugerida, a partir dos achados. */
export function resumirDiagnostico(achados) {
    const tem = (id) => achados.some((a) => a.id === id);
    const ids = new Set(achados.map((a) => a.id));
    const sinal = achados.find((a) => a.id === "sinal-critico" || a.id === "sinal-fraco");
    const quedas = achados.find((a) => a.id === "quedas-24h" || a.id === "quedas-7d");
    let frase, acao, nivel;
    if (tem("cancelado")) { frase = "Contrato cancelado."; acao = "Não há o que diagnosticar. Se o cliente quer voltar, encaminhe ao comercial."; nivel = "info"; }
    else if (tem("suspenso")) { frase = "A internet está cortada porque o contrato está suspenso."; acao = "Veja a fatura em aberto e ofereça promessa de pagamento ou negociação. Não abra visita técnica."; nivel = "atencao"; }
    else if (tem("offline") && (sinal || quedas)) { frase = `Cliente sem conexão${sinal ? ` e ${sinal.titulo.toLowerCase()}` : ""}${quedas ? `, com ${quedas.titulo.toLowerCase()}` : ""}: o problema está na fibra ou na ONU.`; acao = "Abra visita técnica (verificar fibra, conectores e ONU)."; nivel = "critico"; }
    else if (tem("offline")) { frase = "Cliente sem conexão na OLT, sem sinal de problema na fibra."; acao = "Peça para religar a ONU da tomada por 1 minuto; se não voltar, cheque a PON (queda em massa) e abra visita."; nivel = "critico"; }
    else if (quedas?.gravidade === "critico") { frase = `Cliente online, mas com ${quedas.titulo.toLowerCase()}${sinal ? ` e ${sinal.titulo.toLowerCase()}` : ""}.`; acao = sinal ? "Abra visita técnica: o sinal ruim está derrubando a conexão." : "Verifique ONU e energia; se continuar, abra visita técnica."; nivel = "critico"; }
    else if (sinal) { frase = `Cliente online, mas com ${sinal.titulo.toLowerCase()}.`; acao = sinal.gravidade === "critico" ? "Abra visita técnica para medir e limpar conectores." : "Acompanhe; se reclamar de lentidão ou queda, abra visita."; nivel = sinal.gravidade; }
    else if (ids.has("roteador-inacessivel")) { frase = "Fibra e sinal normais, mas o roteador do cliente não respondeu."; acao = "Peça para reiniciar o roteador. Se o Wi-Fi seguir ruim, a causa é o roteador (não a rede)."; nivel = "atencao"; }
    else if (tem("reincidencia")) { frase = "Sem falha técnica agora, mas o cliente abriu vários chamados no mês."; acao = "Escale para o N2 ou combine retorno ativo; o problema pode ser intermitente."; nivel = "atencao"; }
    else if (tem("fatura")) { frase = "Conexão normal. Há fatura em aberto."; acao = "Se o cliente reclama de lentidão, confira o plano; se for cobrança, ofereça a segunda via."; nivel = "info"; }
    else { frase = "Conexão e sinal normais; não achei falha técnica."; acao = "Investigue o Wi-Fi do cliente (aparelho, distância, canal) ou peça novo teste de velocidade."; nivel = "ok"; }
    return { frase, acao, nivel };
}

/**
 * Risco de cancelamento (0 a 100). Só é "alto" quando há problema em pelo menos duas frentes
 * (técnica, atendimento, financeiro), para não acusar o cliente que só atrasou uma fatura.
 */
export function pontuarRisco({ cliente = {}, estabilidade = null } = {}) {
    const motivos = [];
    const frentes = new Set();
    let pontos = 0;
    const soma = (p, frente, texto) => { pontos += p; frentes.add(frente); motivos.push(texto); };
    const eq = piorEquipamento(estabilidade);
    const q24 = eq?.quedas24h ?? 0, q7 = eq?.quedas7d ?? 0;
    if (cancelado(cliente)) return { pontos: 0, nivel: "baixo", motivos: [], frentes: [] };

    if (q24 >= 3) soma(25, "tecnica", `${q24} quedas em 24 h`);
    else if (q7 >= 5) soma(20, "tecnica", `${q7} quedas em 7 dias`);
    else if (q7 >= 3) soma(10, "tecnica", `${q7} quedas em 7 dias`);
    if (eq?.sinal === "critico") soma(10, "tecnica", "sinal crítico");
    if (cliente.conexao?.online === false && !suspenso(cliente)) soma(10, "tecnica", "offline agora");

    const h = cliente.historico;
    if (h) {
        if (h.ultimos30Dias >= 3) soma(25, "atendimento", `${h.ultimos30Dias} chamados em 30 dias`);
        else if (h.ultimos30Dias === 2) soma(15, "atendimento", "2 chamados em 30 dias");
        else if (h.ultimos30Dias === 1) soma(5, "atendimento", "1 chamado em 30 dias");
        if (h.abertos > 0) soma(5, "atendimento", "chamado ainda aberto");
    }
    const media = cliente.mediaAvaliacoes?.media;
    if (typeof media === "number" && media <= 2) soma(20, "atendimento", `avaliou o atendimento com ${String(media).replace(".", ",")}`);
    else if (typeof media === "number" && media <= 3) soma(10, "atendimento", `avaliou o atendimento com ${String(media).replace(".", ",")}`);

    if (suspenso(cliente)) soma(30, "financeiro", "contrato suspenso");
    else if (Number(cliente.financeiro?.emAberto) > 0) soma(20, "financeiro", `fatura em aberto (${dinheiro(cliente.financeiro.emAberto)})`);

    pontos = Math.min(100, pontos);
    const nivel = pontos >= 55 && frentes.size >= 2 ? "alto" : pontos >= 30 && frentes.size >= 2 ? "medio" : "baixo";
    return { pontos, nivel, motivos, frentes: [...frentes] };
}

/** Diagnóstico completo para um contrato. `ligacao.porContrato` devolve a ficha; `olt.estabilidadeDoContrato` o sinal/quedas. */
export function criarServicoDiagnostico({ ligacao, olt, roteador = null, agora = () => Date.now() } = {}) {
    const cache = new Map();
    const lembrar = (k) => { const c = cache.get(k); return c && c.ate > agora() ? c.valor : null; };
    const guardar = (k, valor, ms) => { cache.set(k, { valor, ate: agora() + ms }); if (cache.size > 400) cache.clear(); return valor; };

    async function coletar(empresaId, contrato, { comRoteador = false } = {}) {
        const alvo = String(contrato ?? "").replace(/\D/g, "").slice(0, 20);
        if (!alvo) { const e = new Error("Contrato inválido."); e.status = 400; throw e; }
        const [ficha, est, rot] = await Promise.allSettled([
            ligacao.porContrato(empresaId, alvo),
            olt ? olt.estabilidadeDoContrato(alvo) : Promise.resolve(null),
            comRoteador && roteador ? roteador.ler(alvo) : Promise.resolve(null),
        ]);
        if (ficha.status !== "fulfilled") throw ficha.reason;
        if (!ficha.value?.encontrado) { const e = new Error("Cliente não encontrado no SGP."); e.status = 404; throw e; }
        return {
            alvo,
            cliente: ficha.value.cliente,
            estabilidade: est.status === "fulfilled" ? est.value : null,
            olt: est.status === "fulfilled" ? "ok" : "falhou",
            roteador: !comRoteador ? { estado: "nao_consultado" } : rot.status === "fulfilled" ? rot.value : { estado: "agente_offline" },
        };
    }

    return {
        async diagnosticar(empresaId, contrato, { comRoteador = false } = {}) {
            const d = await coletar(empresaId, contrato, { comRoteador });
            const achados = montarAchados({ cliente: d.cliente, estabilidade: d.estabilidade, roteador: d.roteador });
            const resumo = resumirDiagnostico(achados);
            const risco = pontuarRisco({ cliente: d.cliente, estabilidade: d.estabilidade });
            return { contrato: d.alvo, nome: d.cliente?.nome || "", plano: d.cliente?.plano || "", geradoEm: new Date(agora()).toISOString(), ...resumo, achados, risco, fontes: { olt: d.olt, roteador: d.roteador?.estado ?? "nao_consultado" } };
        },
        /** Só o risco (sem roteador): barato, para o selo do cartão. */
        async risco(empresaId, contrato) {
            const chave = `${empresaId}:${String(contrato).replace(/\D/g, "")}`;
            const guardado = lembrar(chave);
            if (guardado) return guardado;
            const d = await coletar(empresaId, contrato);
            return guardar(chave, { contrato: d.alvo, nome: d.cliente?.nome || "", ...pontuarRisco({ cliente: d.cliente, estabilidade: d.estabilidade }) }, 10 * 60_000);
        },
    };
}
