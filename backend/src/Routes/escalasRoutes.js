// Escalas | quem trabalha e quem folga. Montado em /api/escalas.
// Atrás da chave WORKSCAPE_ESCALAS_ENABLED (padrão desligada): desligada, toda rota responde 404 e o banco não é tocado.
// As tabelas vêm de migrations/20261215_create_escalas.sql (aplicada à mão; este arquivo nunca cria tabela).
// Todos da empresa veem; só administrador (ou ids em WORKSCAPE_ESCALAS_EDITORES) altera.
import { Router } from "express";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { AUDIT_TYPES, registrarAuditoria } from "../services/auditService.js";
import { criarLimitador } from "../services/assistenteIa.js";
import { REGRAS_PADRAO, escalasHabilitado, limparDia, limparPessoa, limparRegras, mesValido, podeEditarEscala } from "../services/escalasLogica.js";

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
const editor = (req, res, next) => {
    if (!podeEditarEscala(req.user)) return res.status(403).json({ error: "Só quem monta a escala pode alterar." });
    const r = limiteEscrita(`${req.user.id}`);
    if (!r.ok) return res.status(429).json({ error: `Muitas ações seguidas. Tente em ${r.tentarEmSeg} s.` });
    next();
};
const auditar = (req, acao, entidadeId, extra = {}) => registrarAuditoria({
    usuario: req.user, empresaId: emp(req), acao, entidade: "escala", entidadeId, tipo: AUDIT_TYPES.AGENDA, origem: "WORKSPACE", req, ...extra,
}).catch((e) => console.error("[escalas] auditoria:", e?.message));

router.get("/status", rota(async (req, res) => {
    res.json({ enabled: true, podeEditar: podeEditarEscala(req.user) });
}));

async function lerRegras(empresaId) {
    const [r] = await db.query("SELECT config FROM escala_regras WHERE empresa_id = ?", [empresaId]);
    if (!r.length) return REGRAS_PADRAO;
    try { return limparRegras(JSON.parse(r[0].config)); } catch { return REGRAS_PADRAO; }
}

/** Pessoas ativas, os dias do mês pedido e as regras. */
router.get("/", rota(async (req, res) => {
    const mes = String(req.query.mes || "");
    if (!mesValido(mes)) falha(400, "Mês inválido (use AAAA-MM).");
    const [pessoas] = await db.query("SELECT id, nome, grupo, usuario_id AS usuarioId, entrada, saida, ordem FROM escala_pessoas WHERE empresa_id = ? AND ativo = 1 ORDER BY grupo, ordem, nome", [emp(req)]);
    // Do último dia da semana anterior ao fim da seguinte: a conferência de folgas e de dias seguidos enxerga a virada do mês.
    const [dias] = await db.query(
        `SELECT pessoa_id AS pessoaId, DATE_FORMAT(data, '%Y-%m-%d') AS data, tipo, entrada, saida, nota
         FROM escala_dias WHERE empresa_id = ? AND data >= DATE_SUB(?, INTERVAL 7 DAY) AND data < DATE_ADD(LAST_DAY(?), INTERVAL 8 DAY)`,
        [emp(req), `${mes}-01`, `${mes}-01`],
    );
    res.json({ mes, pessoas, dias, regras: await lerRegras(emp(req)), podeEditar: podeEditarEscala(req.user) });
}));

router.post("/pessoas", editor, rota(async (req, res) => {
    const p = limparPessoa(req.body);
    if (p.erro) falha(400, p.erro);
    const [dup] = await db.query("SELECT id FROM escala_pessoas WHERE empresa_id = ? AND ativo = 1 AND LOWER(nome) = LOWER(?) AND grupo = ?", [emp(req), p.nome, p.grupo]);
    if (dup.length) falha(409, "Essa pessoa já está na escala.");
    const [r] = await db.query("INSERT INTO escala_pessoas (empresa_id, nome, grupo, entrada, saida, ordem) VALUES (?,?,?,?,?, (SELECT COALESCE(MAX(o.ordem),0)+1 FROM (SELECT ordem FROM escala_pessoas WHERE empresa_id = ?) o))", [emp(req), p.nome, p.grupo, p.entrada, p.saida, emp(req)]);
    await auditar(req, "ESCALA_PESSOA_ADICIONADA", String(r.insertId), { detalhes: p });
    res.status(201).json({ id: r.insertId, ...p });
}));

router.put("/pessoas/:id", editor, rota(async (req, res) => {
    const id = Number(req.params.id);
    const p = limparPessoa(req.body);
    if (p.erro) falha(400, p.erro);
    const [r] = await db.query("UPDATE escala_pessoas SET nome = ?, grupo = ?, entrada = ?, saida = ? WHERE id = ? AND empresa_id = ? AND ativo = 1", [p.nome, p.grupo, p.entrada, p.saida, id, emp(req)]);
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
    await db.query(
        "INSERT INTO escala_regras (empresa_id, config, atualizado_por) VALUES (?,?,?) ON DUPLICATE KEY UPDATE config = VALUES(config), atualizado_por = VALUES(atualizado_por)",
        [emp(req), JSON.stringify(regras), req.user.id],
    );
    await auditar(req, "ESCALA_REGRAS_ALTERADAS", null, { detalhes: regras });
    res.json(regras);
}));

export default router;
