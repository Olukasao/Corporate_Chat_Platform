import db from "../db/db.js";

// "Funções": o que cada setor enxerga no Acessa Workspace. Sem configuração salva, o setor vê tudo (como era antes).
// Administradores sempre veem tudo, para ninguém se trancar para fora.
export const MODULOS = [
    { id: "resumo", rotulo: "Resumo", grupo: "Visão geral" },
    { id: "dashboard", rotulo: "Dashboard", grupo: "Visão geral" },
    { id: "assistente", rotulo: "Inteligência Artificial", grupo: "Visão geral" },
    { id: "lembretes", rotulo: "Lembretes", grupo: "Visão geral" },
    { id: "chat", rotulo: "Chat Interno", grupo: "Comunicação" },
    { id: "agenda", rotulo: "Agenda de Técnicos", grupo: "Operação" },
    { id: "contratacoes", rotulo: "Contratações", grupo: "Operação" },
    { id: "chamados", rotulo: "Chamados", grupo: "Operação" },
    // "desde": módulo criado depois que alguns setores já tinham funções salvas; entra neles até o admin salvar de novo
    { id: "retiradas", rotulo: "Retiradas e Cancelamentos", grupo: "Operação", desde: "2026-12-02" },
    { id: "compras", rotulo: "Compras (solicitação de materiais)", grupo: "Operação", desde: "2026-12-07" },
    { id: "rede", rotulo: "Rede (OLT)", grupo: "Operação" },
    { id: "tools", rotulo: "Ferramentas", grupo: "Operação" },
    { id: "terminal", rotulo: "Terminal", grupo: "Operação" },
    { id: "atendimento", rotulo: "Atendimento (chat com clientes)", grupo: "Operação" },
    { id: "navegador", rotulo: "Navegador", grupo: "Operação" },
    // Entra no roteador do cliente: só aparece para o setor que o administrador marcar (nunca por padrão)
    { id: "roteador", rotulo: "Roteador do cliente", grupo: "Operação", fechado: true },
    { id: "suporte", rotulo: "Suporte T.I.", grupo: "Operação" },
    // Lista de clientes em atraso (dado financeiro): fechado, só administrador ou setor marcado
    { id: "cobranca", rotulo: "Clientes em atraso", grupo: "Operação", fechado: true },
    { id: "cursos", rotulo: "Cursos", grupo: "Conteúdo" },
    { id: "marketing", rotulo: "Marketing", grupo: "Conteúdo" },
    { id: "acervo", rotulo: "Acervo", grupo: "Conteúdo", desde: "2026-12-03" },
];
const IDS = new Set(MODULOS.map((m) => m.id));

// Módulos liberados só para pessoas específicas (pelo primeiro nome), valendo inclusive para administradores e
// independente do setor. Pedido do Lucas em 02/12/2026: Retiradas e Cancelamentos só para estas quatro pessoas.
export const SOMENTE_PESSOAS = {
    retiradas: ["carlinhos", "alexandre", "carlos", "diego"],
};
export const primeiroNome = (nome) => String(nome || "").trim().split(/\s+/)[0]
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const aplicarPessoas = (lista, nome) => {
    const quem = primeiroNome(nome);
    const fora = Object.entries(SOMENTE_PESSOAS).filter(([, nomes]) => !nomes.includes(quem)).map(([id]) => id);
    const dentro = Object.entries(SOMENTE_PESSOAS).filter(([, nomes]) => nomes.includes(quem)).map(([id]) => id);
    return [...new Set([...lista.filter((id) => !fora.includes(id)), ...dentro])];
};
/** Módulos "fechados": setor sem configuração salva NÃO os vê (só administradores, ou setores em que foram marcados). */
const PADRAO_ABERTO = MODULOS.filter((m) => !m.fechado).map((m) => m.id);

let garantida = null;
export const garantirTabelaFuncoes = () => {
    garantida ??= db.query(`
        CREATE TABLE IF NOT EXISTS workspace_funcoes_setor (
            empresa_id INT NOT NULL,
            setor_id INT NOT NULL,
            modulos TEXT NOT NULL,
            atualizado_por INT NULL,
            atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (empresa_id, setor_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((e) => { garantida = null; throw e; });
    return garantida;
};

/** Soma os módulos abertos criados depois que a configuração do setor foi salva (o admin ainda não teve como marcá-los). */
const comNovos = (lista, atualizadoEm) => {
    const quando = atualizadoEm ? new Date(atualizadoEm).getTime() : 0;
    const novos = MODULOS.filter((m) => m.desde && !m.fechado && quando < new Date(`${m.desde}T00:00:00-03:00`).getTime()).map((m) => m.id);
    return [...new Set([...lista, ...novos])];
};

const limpar = (lista) => [...new Set((Array.isArray(lista) ? lista : []).map(String).filter((id) => IDS.has(id)))];

/** Módulos liberados para o usuário, ou null quando não há restrição. */
export const modulosDoUsuario = async (usuario) => {
    if (!usuario) return aplicarPessoas(PADRAO_ABERTO, "");
    let { setor_id: setorId, empresa_id: empresaId, nome } = usuario;
    if ((setorId === undefined || empresaId === undefined || nome === undefined) && usuario.id) {
        const [r] = await db.query("SELECT setor_id, empresa_id, nome FROM usuarios WHERE id = ?", [usuario.id]);
        setorId = r[0]?.setor_id;
        empresaId = r[0]?.empresa_id;
        nome = r[0]?.nome;
    }
    // Administrador vê tudo, menos o que é só de pessoas específicas
    if (usuario.perfil === "admin") return aplicarPessoas(MODULOS.map((m) => m.id), nome);
    if (!setorId) return aplicarPessoas(PADRAO_ABERTO, nome);
    await garantirTabelaFuncoes();
    const [rows] = await db.query("SELECT modulos, atualizado_em FROM workspace_funcoes_setor WHERE empresa_id = ? AND setor_id = ?", [empresaId, setorId]);
    let lista = PADRAO_ABERTO;
    if (rows[0]) { try { lista = comNovos(limpar(JSON.parse(rows[0].modulos)), rows[0].atualizado_em); } catch { /* padrão */ } }
    return aplicarPessoas(lista, nome);
};

/** Para conferir no log quem recebe cada módulo restrito a pessoas. */
export const logarPessoasLiberadas = async () => {
    try {
        const [rows] = await db.query("SELECT id, nome FROM usuarios WHERE deletado_em IS NULL");
        for (const [mod, nomes] of Object.entries(SOMENTE_PESSOAS)) {
            const quem = rows.filter((u) => nomes.includes(primeiroNome(u.nome))).map((u) => `${u.id}:${u.nome}`);
            console.log(`[FUNCOES] ${mod} liberado só para: ${quem.join(", ") || "ninguém"}`);
        }
    } catch (e) { console.warn("[FUNCOES] não deu para listar pessoas liberadas:", e?.message); }
};

export const usuarioTemModulo = async (usuario, modulo) => {
    const lista = await modulosDoUsuario(usuario);
    return lista.includes(modulo);
};

export const listarFuncoes = async (empresaId) => {
    await garantirTabelaFuncoes();
    const [setores] = await db.query("SELECT id, nome FROM setores WHERE empresa_id = ? ORDER BY nome ASC", [empresaId]);
    const [config] = await db.query("SELECT setor_id, modulos, atualizado_em FROM workspace_funcoes_setor WHERE empresa_id = ?", [empresaId]);
    const [contagem] = await db.query("SELECT setor_id, COUNT(*) AS total FROM usuarios WHERE empresa_id = ? AND deletado_em IS NULL GROUP BY setor_id", [empresaId]);
    const porSetor = new Map(config.map((c) => { try { return [c.setor_id, comNovos(limpar(JSON.parse(c.modulos)), c.atualizado_em)]; } catch { return [c.setor_id, null]; } }));
    const pessoas = new Map(contagem.map((c) => [c.setor_id, Number(c.total)]));
    return {
        modulos: MODULOS,
        setores: setores.map((s) => ({ id: s.id, nome: s.nome, pessoas: pessoas.get(s.id) || 0, modulos: porSetor.get(s.id) ?? null })),
    };
};

/** modulos = null volta ao padrão (vê tudo). */
export const salvarFuncao = async (empresaId, setorId, modulos, adminId) => {
    await garantirTabelaFuncoes();
    const [s] = await db.query("SELECT id FROM setores WHERE id = ? AND empresa_id = ?", [setorId, empresaId]);
    if (!s[0]) { const e = new Error("Setor não encontrado."); e.status = 404; throw e; }
    if (modulos === null) {
        await db.query("DELETE FROM workspace_funcoes_setor WHERE empresa_id = ? AND setor_id = ?", [empresaId, setorId]);
        return null;
    }
    const lista = limpar(modulos);
    await db.query(
        `INSERT INTO workspace_funcoes_setor (empresa_id, setor_id, modulos, atualizado_por) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE modulos = VALUES(modulos), atualizado_por = VALUES(atualizado_por)`,
        [empresaId, setorId, JSON.stringify(lista), adminId ?? null],
    );
    return lista;
};
