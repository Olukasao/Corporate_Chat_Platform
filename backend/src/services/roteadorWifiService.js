// Troca de senha/nome do Wi-Fi do cliente pedida pela equipe (Workspace > Roteador do cliente).
// Quem troca é o agente interno, pela MESMA fila da Central do Assinante: aqui o chat só confere a permissão, limita o uso,
// registra quem pediu (sem a senha) e repassa o pedido à Central com o token da equipe (ROUTER_WIFI_STAFF_TOKEN).
import { registrarAuditoria, AUDIT_LEVELS, AUDIT_TYPES } from "./auditService.js";
import { servicoRoteadorStaff } from "./roteadorStaffService.js";

const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });
const somenteDigitos = (v) => String(v ?? "").replace(/\D/g, "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mesmas regras da Central (validateWifiPassword), para avisar antes de mandar. A Central confere de novo. */
export function problemaNaSenha(senha) {
    const s = String(senha ?? "");
    if (s.length < 8) return "A senha precisa ter pelo menos 8 caracteres.";
    if (s.length > 63) return "A senha pode ter no máximo 63 caracteres.";
    if (!/^[\x20-\x7E]+$/.test(s)) return "Use só letras sem acento, números, espaço e símbolos comuns.";
    if (s !== s.trim()) return "A senha não pode começar nem terminar com espaço.";
    if (!/[A-Z]/.test(s)) return "A senha precisa ter pelo menos uma letra maiúscula.";
    if (!/[0-9]/.test(s)) return "A senha precisa ter pelo menos um número.";
    if (!/[^A-Za-z0-9]/.test(s)) return "A senha precisa ter pelo menos um caractere especial.";
    return null;
}

/** Senha forte e fácil de ditar por telefone (ex.: "Bravo4827#"): sem letras/números que confundem (O/0, l/1, I). */
export function gerarSenha(aleatorio = Math.random) {
    const mai = "ABCDEFGHJKLMNPQRSTUVWXYZ", min = "abcdefghijkmnpqrstuvwxyz", num = "23456789", esp = "#@*!";
    const pega = (s) => s[Math.floor(aleatorio() * s.length)];
    return pega(mai) + Array.from({ length: 4 }, () => pega(min)).join("") + Array.from({ length: 4 }, () => pega(num)).join("") + pega(esp);
}

/** Só o que a tela usa (a Central já não manda senha, IP nem MAC; aqui ainda cortamos o resto). */
export function resumirTarefa(j = {}) {
    return {
        id: String(j.id ?? ""),
        tipo: j.tipo === "nome" ? "nome" : "senha",
        estado: String(j.estado ?? ""),
        terminou: Boolean(j.terminou),
        conferido: Boolean(j.conferido),
        aceito: Boolean(j.aceito),
        mensagem: String(j.mensagem ?? "").slice(0, 300),
        erro: j.erro ? String(j.erro).slice(0, 40) : null,
        perguntarSeConectou: Boolean(j.perguntarSeConectou),
        conectou: typeof j.conectou === "boolean" ? j.conectou : null,
        chamado: j.chamado ? String(j.chamado).slice(0, 30) : null,
        abrindoChamado: Boolean(j.abrindoChamado),
        roteador: j.roteador ? String(j.roteador).slice(0, 100) : null,
        nomes: j.nomes && typeof j.nomes === "object" ? { "2.4GHz": String(j.nomes["2.4GHz"] ?? "").slice(0, 40), "5GHz": String(j.nomes["5GHz"] ?? "").slice(0, 40) } : null,
        criadoEm: j.criadoEm ?? null,
        terminouEm: j.terminouEm ?? null,
    };
}

export function criarServicoRoteadorWifi({
    env = process.env,
    fetchImpl = globalThis.fetch,
    auditar = registrarAuditoria,
    leitura = servicoRoteadorStaff,
    agora = () => Date.now(),
} = {}) {
    const base = () => String(env.WIFI_EQUIPE_URL || "https://acessanet.com.br/api/integracoes/wifi/equipe").trim().replace(/\/+$/, "");
    const token = () => String(env.ROUTER_WIFI_STAFF_TOKEN || "").trim();

    // por pessoa: 6 trocas em 10 minutos (cada uma mexe no roteador de um cliente de verdade)
    const usos = new Map();
    const limitar = (usuarioId) => {
        const t = agora();
        const recentes = (usos.get(usuarioId) ?? []).filter((x) => t - x < 10 * 60_000);
        if (recentes.length >= 6) throw erro("Muitas trocas seguidas. Espere alguns minutos.", 429);
        recentes.push(t);
        usos.set(usuarioId, recentes);
    };

    const central = async (metodo, caminho, corpo) => {
        if (!token()) throw erro("A troca automática do Wi-Fi não está ligada neste servidor.", 503);
        let res;
        try {
            res = await fetchImpl(`${base()}${caminho}`, {
                method: metodo,
                headers: { Authorization: `Bearer ${token()}`, Accept: "application/json", ...(corpo ? { "Content-Type": "application/json" } : {}) },
                body: corpo ? JSON.stringify(corpo) : undefined,
                signal: AbortSignal.timeout(20_000),
                redirect: "error",
            });
        } catch {
            throw erro("A Central do site não respondeu. Tente de novo.", 503);
        }
        const dados = await res.json().catch(() => ({}));
        if (res.ok) return dados;
        // mensagens da Central são pensadas para a tela (sem detalhe técnico); 401 = token errado, problema nosso
        if (res.status === 401) throw erro("A troca automática não está configurada certo. Avise a T.I.", 503);
        if (res.status === 404 && !dados?.error) throw erro("A Central do site ainda não tem a troca pela equipe.", 503);
        const mensagem = String(dados?.error?.message ?? "Não foi possível concluir agora.").slice(0, 300);
        throw erro(mensagem, res.status === 400 ? 400 : res.status >= 500 ? 503 : res.status);
    };

    const contratoValido = (contrato) => {
        const alvo = somenteDigitos(contrato);
        if (!alvo || alvo.length > 12 || String(contrato).trim() !== alvo) throw erro("Contrato inválido.");
        return alvo;
    };
    const quem = (usuario) => String(usuario?.nome ?? usuario?.id ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
    const registrar = (usuario, acao, contrato, metadata, req) =>
        Promise.resolve(auditar({
            usuario, acao, entidade: "contrato", entidadeId: contrato, tipo: AUDIT_TYPES.SISTEMA, nivel: AUDIT_LEVELS.IMPORTANT, origem: "WORKSPACE", metadata, req,
        })).catch((e) => console.error("[roteador-wifi] auditoria:", e?.message));

    /** Modelo do roteador e se ele troca sozinho (leitura somente-leitura pelo agente, reaproveitada por 5 min na Central). */
    const situacao = async (contrato) => {
        const alvo = contratoValido(contrato);
        const r = await leitura.ler(alvo);
        return { contrato: alvo, ligado: Boolean(token()), ...r };
    };

    const trocarSenha = async (usuario, contrato, senha, { req = null } = {}) => {
        const alvo = contratoValido(contrato);
        const problema = problemaNaSenha(senha);
        if (problema) throw erro(problema, 422);
        limitar(usuario.id);
        try {
            const { job } = await central("POST", "/senha", { contrato: alvo, senha: String(senha), por: quem(usuario) });
            await registrar(usuario, "roteador.wifi_senha_pedida", alvo, { tarefa: job?.id ?? null, resultado: "pedido" }, req);
            return { tarefa: resumirTarefa(job) };
        } catch (e) {
            await registrar(usuario, "roteador.wifi_senha_negada", alvo, { resultado: String(e?.message ?? "erro").slice(0, 120) }, req);
            throw e;
        }
    };

    const trocarNome = async (usuario, contrato, nome, { req = null } = {}) => {
        const alvo = contratoValido(contrato);
        const texto = String(nome ?? "").slice(0, 60);
        if (!texto) throw erro("Digite o nome da rede.", 422); // o resto das regras do nome a Central confere e explica
        limitar(usuario.id);
        try {
            const { job } = await central("POST", "/nome", { contrato: alvo, nome: texto, por: quem(usuario) });
            await registrar(usuario, "roteador.wifi_nome_pedido", alvo, { tarefa: job?.id ?? null, nome: texto }, req);
            return { tarefa: resumirTarefa(job) };
        } catch (e) {
            await registrar(usuario, "roteador.wifi_nome_negado", alvo, { resultado: String(e?.message ?? "erro").slice(0, 120) }, req);
            throw e;
        }
    };

    const tarefa = async (id) => {
        if (!UUID.test(String(id ?? ""))) throw erro("Pedido inválido.");
        const { job } = await central("GET", `/tarefas/${id}`);
        return { tarefa: resumirTarefa(job) };
    };

    const conectou = async (usuario, id, sim, { contrato = "", req = null } = {}) => {
        if (!UUID.test(String(id ?? ""))) throw erro("Pedido inválido.");
        if (typeof sim !== "boolean") throw erro("Responda sim ou não.");
        const r = await central("POST", `/tarefas/${id}/conectou`, { conectou: sim });
        const alvo = somenteDigitos(contrato).slice(0, 12) || null;
        await registrar(usuario, "roteador.wifi_cliente_conectou", alvo, { tarefa: id, conectou: sim, chamado: r?.job?.chamado ?? null }, req);
        return { tarefa: resumirTarefa(r?.job), chamadoAberto: Boolean(r?.ticketOpened) };
    };

    return { situacao, trocarSenha, trocarNome, tarefa, conectou, gerarSenha: () => gerarSenha() };
}

export const servicoRoteadorWifi = criarServicoRoteadorWifi();
