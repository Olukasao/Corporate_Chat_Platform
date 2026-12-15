// Escalas | quem trabalha e quem folga. Montado em /api/escalas.
// Atrás da chave WORKSCAPE_ESCALAS_ENABLED (padrão desligada): desligada, toda rota responde 404 e o banco não é tocado.
// As tabelas vêm de migrations/20261215_create_escalas.sql (aplicada à mão; este arquivo nunca cria tabela).
// Todos da empresa veem; só administrador (ou ids em WORKSCAPE_ESCALAS_EDITORES) altera.
import { Router } from "express";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { AUDIT_TYPES, registrarAuditoria } from "../services/auditService.js";
import { criarLimitador } from "../services/assistenteIa.js";
import { EDICAO_PADRAO, REGRAS_PADRAO, escalasHabilitado, limparDia, limparEdicao, limparExtra, limparPadrao, limparPessoa, limparRegras, mesValido, podeEditarEscala } from "../services/escalasLogica.js";

const lerPadrao = (v) => { try { const o = typeof v === "string" ? JSON.parse(v) : v; const l = limparPadrao(o); return l && !l.erro ? l : null; } catch { return null; } };

const router = Router();
router.use((_req, res, next) => (escalasHabilitado() ? next() : res.status(404).json({ error: "Não encontrado." })), authMiddleware);

const limiteEscrita = criarLimitador({ max: 120, janelaMs: 60_000 });
class Falha extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const falha = (status, msg) => { throw new Falha(status, msg); };
const rota = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) {
        if (e instanceof Falha) return res.status(e.status).json({ error: e.message });
        if (e?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ error: "Escalas ainda não instaladas neste banco (falta a migração)." });
        console.error("[escalas]", e?.message);
        res.status(500).json({ error: "Não foi possível concluir. Tente de novo." });
    }
};
const emp = (req) => Number(req.user.empresa_id);
/** Regras + permissões da empresa (uma linha em escala_regras). */
async function lerConfig(empresaId) {
    const [r] = await db.query("SELECT config FROM escala_regras WHERE empresa_id = ?", [empresaId]);
    if (!r.length) return { regras: REGRAS_PADRAO, edicao: EDICAO_PADRAO };
    try {
        const bruto = JSON.parse(r[0].config);
        return { regras: limparRegras(bruto), edicao: limparEdicao(bruto.edicao) };
    } catch { return { regras: REGRAS_PADRAO, edicao: EDICAO_PADRAO }; }
}
async function gravarConfig(req, regras, edicao) {
    await db.query(
        "INSERT INTO escala_regras (empresa_id, config, atualizado_por) VALUES (?,?,?) ON DUPLICATE KEY UPDATE config = VALUES(config), atualizado_por = VALUES(atualizado_por)",
        [emp(req), JSON.stringify({ ...regras, edicao }), req.user.id],
    );
}
const editor = async (req, res, next) => {
    try {
        const { edicao } = await lerConfig(emp(req));
        if (!podeEditarEscala(req.user, edicao)) return res.status(403).json({ error: "A edição da escala está restrita. Peça a um administrador." });
        const r = limiteEscrita(`${req.user.id}`);
        if (!r.ok) return res.status(429).json({ error: `Muitas ações seguidas. Tente em ${r.tentarEmSeg} s.` });
        return next();
    } catch (e) {
        if (e?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ error: "Escalas ainda não instaladas neste banco (falta a migração)." });
        console.error("[escalas]", e?.message);
        return res.status(500).json({ error: "Não foi possível concluir. Tente de novo." });
    }
};
const soAdmin = (req, res, next) => (req.user.perfil === "admin" ? next() : res.status(403).json({ error: "Só administrador." }));
const auditar = (req, acao, entidadeId, extra = {}) => registrarAuditoria({
    usuario: req.user, empresaId: emp(req), acao, entidade: "escala", entidadeId, tipo: AUDIT_TYPES.AGENDA, origem: "WORKSPACE", req, ...extra,
}).catch((e) => console.error("[escalas] auditoria:", e?.message));

router.get("/status", rota(async (req, res) => {
    const { edicao } = await lerConfig(emp(req));
    res.json({ enabled: true, podeEditar: podeEditarEscala(req.user, edicao), admin: req.user.perfil === "admin" });
}));

/** Pessoas ativas, os dias do mês pedido e as regras. */
router.get("/", rota(async (req, res) => {
    const mes = String(req.query.mes || "");
    if (!mesValido(mes)) falha(400, "Mês inválido (use AAAA-MM).");
    const [pessoas] = await db.query("SELECT id, nome, grupo, usuario_id AS usuarioId, entrada, saida, ordem, padrao, equipe FROM escala_pessoas WHERE empresa_id = ? AND ativo = 1 ORDER BY grupo, ordem, nome", [emp(req)]);
    for (const x of pessoas) x.padrao = lerPadrao(x.padrao);
    // Do último dia da semana anterior ao fim da seguinte: a conferência de folgas e de dias seguidos enxerga a virada do mês.
    const [dias] = await db.query(
        `SELECT pessoa_id AS pessoaId, DATE_FORMAT(data, '%Y-%m-%d') AS data, tipo, entrada, saida, nota
         FROM escala_dias WHERE empresa_id = ? AND data >= DATE_SUB(?, INTERVAL 7 DAY) AND data < DATE_ADD(LAST_DAY(?), INTERVAL 8 DAY)`,
        [emp(req), `${mes}-01`, `${mes}-01`],
    );
    const [extras] = await db.query(
        `SELECT e.id, e.pessoa_id AS pessoaId, DATE_FORMAT(e.data, '%Y-%m-%d') AS data, e.minutos, e.destino, e.motivo, u.nome AS lancadoPor
         FROM escala_extras e LEFT JOIN usuarios u ON u.id = e.criado_por
         WHERE e.empresa_id = ? AND e.excluido_em IS NULL AND e.data >= ? AND e.data <= LAST_DAY(?) ORDER BY e.data, e.id`,
        [emp(req), `${mes}-01`, `${mes}-01`],
    );
    // Banco de horas (de sempre, não só do mês): minutos que entraram e dias de folga "banco" já usados.
    const [creditos] = await db.query("SELECT pessoa_id AS pessoaId, SUM(minutos) AS creditoMin FROM escala_extras WHERE empresa_id = ? AND destino = 'banco' AND excluido_em IS NULL GROUP BY pessoa_id", [emp(req)]);
    const [usados] = await db.query("SELECT pessoa_id AS pessoaId, COUNT(*) AS dias FROM escala_dias WHERE empresa_id = ? AND tipo = 'banco' GROUP BY pessoa_id", [emp(req)]);
    const banco = new Map();
    for (const c of creditos) banco.set(c.pessoaId, { pessoaId: c.pessoaId, creditoMin: Number(c.creditoMin), diasUsados: 0 });
    for (const u of usados) banco.set(u.pessoaId, { ...(banco.get(u.pessoaId) ?? { pessoaId: u.pessoaId, creditoMin: 0 }), diasUsados: Number(u.dias) });
    const { regras, edicao } = await lerConfig(emp(req));
    res.json({ mes, pessoas, dias, extras, banco: [...banco.values()], regras, podeEditar: podeEditarEscala(req.user, edicao), admin: req.user.perfil === "admin" });
}));

router.post("/pessoas", editor, rota(async (req, res) => {
    const p = limparPessoa(req.body);
    if (p.erro) falha(400, p.erro);
    const [dup] = await db.query("SELECT id FROM escala_pessoas WHERE empresa_id = ? AND ativo = 1 AND LOWER(nome) = LOWER(?) AND grupo = ?", [emp(req), p.nome, p.grupo]);
    if (dup.length) falha(409, "Essa pessoa já está na escala.");
    const [r] = await db.query("INSERT INTO escala_pessoas (empresa_id, nome, grupo, entrada, saida, padrao, equipe, ordem) VALUES (?,?,?,?,?,?,?, (SELECT COALESCE(MAX(o.ordem),0)+1 FROM (SELECT ordem FROM escala_pessoas WHERE empresa_id = ?) o))", [emp(req), p.nome, p.grupo, p.entrada, p.saida, p.padrao ? JSON.stringify(p.padrao) : null, p.equipe, emp(req)]);
    await auditar(req, "ESCALA_PESSOA_ADICIONADA", String(r.insertId), { detalhes: p });
    res.status(201).json({ id: r.insertId, ...p });
}));

router.put("/pessoas/:id", editor, rota(async (req, res) => {
    const id = Number(req.params.id);
    const p = limparPessoa(req.body);
    if (p.erro) falha(400, p.erro);
    const [r] = await db.query("UPDATE escala_pessoas SET nome = ?, grupo = ?, entrada = ?, saida = ?, padrao = ?, equipe = ? WHERE id = ? AND empresa_id = ? AND ativo = 1", [p.nome, p.grupo, p.entrada, p.saida, p.padrao ? JSON.stringify(p.padrao) : null, p.equipe, id, emp(req)]);
    if (!r.affectedRows) falha(404, "Pessoa não encontrada.");
    await auditar(req, "ESCALA_PESSOA_EDITADA", String(id), { detalhes: p });
    res.json({ id, ...p });
}));

// Sai da escala, mas o histórico dos dias fica guardado.
router.delete("/pessoas/:id", editor, rota(async (req, res) => {
    const id = Number(req.params.id);
    const [r] = await db.query("UPDATE escala_pessoas SET ativo = 0 WHERE id = ? AND empresa_id = ? AND ativo = 1", [id, emp(req)]);
    if (!r.affectedRows) falha(404, "Pessoa não encontrada.");
    await auditar(req, "ESCALA_PESSOA_REMOVIDA", String(id));
    res.json({ ok: true });
}));

/** Várias marcações de uma vez (gerar mês, limpar mês ou um clique): tudo ou nada. */
router.put("/dias", editor, rota(async (req, res) => {
    const itens = Array.isArray(req.body?.itens) ? req.body.itens : null;
    if (!itens || !itens.length) falha(400, "Nada para salvar.");
    if (itens.length > 1500) falha(400, "Muitas marcações de uma vez.");
    const dias = itens.map(limparDia);
    const ruim = dias.find((d) => d.erro);
    if (ruim) falha(400, ruim.erro);
    const ids = [...new Set(dias.map((d) => d.pessoaId))];
    const [validas] = await db.query("SELECT id FROM escala_pessoas WHERE empresa_id = ? AND id IN (?)", [emp(req), ids]);
    if (validas.length !== ids.length) falha(404, "Pessoa não encontrada.");
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        for (const d of dias) {
            if (d.limpar) await conn.query("DELETE FROM escala_dias WHERE empresa_id = ? AND pessoa_id = ? AND data = ?", [emp(req), d.pessoaId, d.data]);
            else await conn.query(
                `INSERT INTO escala_dias (empresa_id, pessoa_id, data, tipo, entrada, saida, nota, atualizado_por) VALUES (?,?,?,?,?,?,?,?)
                 ON DUPLICATE KEY UPDATE tipo = VALUES(tipo), entrada = VALUES(entrada), saida = VALUES(saida), nota = VALUES(nota), atualizado_por = VALUES(atualizado_por)`,
                [emp(req), d.pessoaId, d.data, d.tipo, d.entrada, d.saida, d.nota, req.user.id],
            );
        }
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    await auditar(req, "ESCALA_DIAS_ALTERADOS", null, { detalhes: { total: dias.length, de: dias.map((d) => d.data).sort()[0], ate: dias.map((d) => d.data).sort().at(-1) } });
    req.app.get("io")?.to(`empresa_${emp(req)}`).emit("escala:mudou", { por: req.user.id });
    res.json({ ok: true, total: dias.length });
}));

router.put("/regras", editor, rota(async (req, res) => {
    const regras = limparRegras(req.body);
    const { edicao } = await lerConfig(emp(req));
    await gravarConfig(req, regras, edicao);
    await auditar(req, "ESCALA_REGRAS_ALTERADAS", null, { detalhes: regras });
    res.json(regras);
}));

/** Painel de administração: quem pode editar a escala. */
router.get("/permissoes", soAdmin, rota(async (req, res) => {
    const { edicao } = await lerConfig(emp(req));
    const [usuarios] = await db.query(`SELECT u.id, u.nome, s.nome AS setor FROM usuarios u LEFT JOIN setores s ON s.id = u.setor_id WHERE u.empresa_id = ? AND u.deletado_em IS NULL ORDER BY u.nome LIMIT 500`, [emp(req)]);
    res.json({ ...edicao, usuarios });
}));
router.put("/permissoes", soAdmin, rota(async (req, res) => {
    const edicao = limparEdicao(req.body);
    const { regras } = await lerConfig(emp(req));
    await gravarConfig(req, regras, edicao);
    await auditar(req, "ESCALA_PERMISSOES_ALTERADAS", null, { detalhes: edicao });
    req.app.get("io")?.to(`empresa_${emp(req)}`).emit("escala:mudou", { por: req.user.id });
    res.json(edicao);
}));

/** Hora extra: lançar e apagar (apagar guarda quem apagou). */
router.post("/extras", editor, rota(async (req, res) => {
    const x = limparExtra(req.body);
    if (x.erro) falha(400, x.erro);
    const [p] = await db.query("SELECT id FROM escala_pessoas WHERE id = ? AND empresa_id = ? AND ativo = 1", [x.pessoaId, emp(req)]);
    if (!p.length) falha(404, "Pessoa não encontrada.");
    const [r] = await db.query("INSERT INTO escala_extras (empresa_id, pessoa_id, data, minutos, destino, motivo, criado_por) VALUES (?,?,?,?,?,?,?)", [emp(req), x.pessoaId, x.data, x.minutos, x.destino, x.motivo, req.user.id]);
    await auditar(req, "ESCALA_EXTRA_LANCADA", String(r.insertId), { detalhes: x });
    req.app.get("io")?.to(`empresa_${emp(req)}`).emit("escala:mudou", { por: req.user.id });
    res.status(201).json({ id: r.insertId, ...x });
}));
router.delete("/extras/:id", editor, rota(async (req, res) => {
    const id = Number(req.params.id);
    const [r] = await db.query("UPDATE escala_extras SET excluido_em = NOW(), excluido_por = ? WHERE id = ? AND empresa_id = ? AND excluido_em IS NULL", [req.user.id, id, emp(req)]);
    if (!r.affectedRows) falha(404, "Lançamento não encontrado.");
    await auditar(req, "ESCALA_EXTRA_APAGADA", String(id));
    req.app.get("io")?.to(`empresa_${emp(req)}`).emit("escala:mudou", { por: req.user.id });
    res.json({ ok: true });
}));

export default router;
