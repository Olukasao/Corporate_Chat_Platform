import db from "../db/db.js";

// Painel de Retiradas e Cancelamentos: um documento por empresa ({ orders, sheets }), compartilhado por todos que
// têm o módulo. "versao" evita que uma pessoa apague sem querer o que outra acabou de importar.
const STATUS = {
    // Igual a STATUS em acessa-workspace-desktop/src/modules/retiradas/importCore.ts
    retirada: ["Pendente", "Enviado para campo", "Equipamento retirado", "Não retirado", "Concluído"],
    cancelamento: ["Pendente", "Enviado para campo", "Contrato cancelado", "Revertido", "Concluído"],
};

let garantida = null;
const garantirTabela = () => {
    garantida ??= db.query(`
        CREATE TABLE IF NOT EXISTS workspace_retiradas (
            empresa_id INT NOT NULL PRIMARY KEY,
            dados LONGTEXT NOT NULL,
            versao INT NOT NULL DEFAULT 0,
            atualizado_por INT NULL,
            atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((e) => { garantida = null; throw e; });
    return garantida;
};

const erro = (status, msg, extra) => Object.assign(new Error(msg), { status, ...extra });

export const validarEstado = (d, status = STATUS) => {
    const texto = (v) => typeof v === "string";
    if (!d || !Array.isArray(d.orders) || !Array.isArray(d.sheets)) return false;
    if (!d.sheets.every((s) => s && texto(s.id) && texto(s.name) && status[s.type])) return false;
    return d.orders.every((o) => o && texto(o.id) && texto(o.sheetId) && status[o.type] && texto(o.status)
        && o.data && typeof o.data === "object" && Array.isArray(o.history));
};

const ler = async (empresaId, conn = db, trava = false) => {
    const [r] = await conn.query(`SELECT dados, versao FROM workspace_retiradas WHERE empresa_id = ?${trava ? " FOR UPDATE" : ""}`, [empresaId]);
    if (!r[0]) return { versao: 0, dados: { orders: [], sheets: [] } };
    return { versao: Number(r[0].versao), dados: JSON.parse(r[0].dados) };
};

const gravar = (conn, empresaId, dados, versao, usuarioId) => conn.query(
    `INSERT INTO workspace_retiradas (empresa_id, dados, versao, atualizado_por) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE dados = VALUES(dados), versao = VALUES(versao), atualizado_por = VALUES(atualizado_por)`,
    [empresaId, JSON.stringify(dados), versao, usuarioId ?? null],
);

const emTransacao = async (fn) => {
    await garantirTabela();
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const r = await fn(conn);
        await conn.commit();
        return r;
    } catch (e) {
        await conn.rollback().catch(() => {});
        throw e;
    } finally {
        conn.release();
    }
};

export const obterRetiradas = async (empresaId, desde) => {
    await garantirTabela();
    if (desde !== undefined) {
        const [r] = await db.query("SELECT versao FROM workspace_retiradas WHERE empresa_id = ?", [empresaId]);
        if (Number(r[0]?.versao ?? 0) === Number(desde)) return { versao: Number(desde), semMudanca: true };
    }
    return ler(empresaId);
};

/** Troca o documento inteiro (importar, remover planilha, restaurar backup). */
export const substituirRetiradas = (usuario, versaoBase, dados) => emTransacao(async (conn) => {
    if (!validarEstado(dados)) throw erro(400, "Dados inválidos.");
    const atual = await ler(usuario.empresa_id, conn, true);
    if (Number(versaoBase) !== atual.versao) throw erro(409, "Outra pessoa mudou o painel. Tente de novo.", { atual });
    const versao = atual.versao + 1;
    await gravar(conn, usuario.empresa_id, dados, versao, usuario.id);
    return { versao, dados };
});

/** Muda status e/ou observação de uma ordem, registrando no histórico quem fez. */
export const alterarOrdem = (usuario, id, { status, note }) => emTransacao(async (conn) => {
    const atual = await ler(usuario.empresa_id, conn, true);
    const ordem = atual.dados.orders.find((o) => o.id === id);
    if (!ordem) throw erro(404, "Ordem não encontrada (pode ter sido removida).");
    const agora = new Date().toISOString();
    const por = usuario.nome || "Sem nome";
    if (status !== undefined) {
        if (!STATUS[ordem.type]?.includes(status)) throw erro(400, "Status inválido.");
        if (status !== ordem.status) {
            ordem.history.push({ at: agora, by: por, text: `Status: ${ordem.status} → ${status}` });
            ordem.status = status;
        }
    }
    if (note !== undefined) {
        const nota = String(note).slice(0, 5000);
        ordem.note = nota;
        ordem.history.push({ at: agora, by: por, text: "Observação salva: " + nota });
    }
    const versao = atual.versao + 1;
    await gravar(conn, usuario.empresa_id, atual.dados, versao, usuario.id);
    return { versao, ordem };
});
