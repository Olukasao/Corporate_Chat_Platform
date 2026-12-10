// Workscape Pulse | Calendário Colaborativo e Diário Operacional. Montado em /api/calendario-colaborativo.
// Atrás da chave WORKSCAPE_PULSE_CALENDAR_ENABLED (padrão desligada): desligada, toda rota responde 404,
// nenhum socket do calendário é atendido e o banco não é tocado. As tabelas vêm de
// migrations/20261210_create_calendario_colaborativo.sql (aplicada à mão; este arquivo nunca cria tabela).
import { Router } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import multer from "multer";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { getJwtSecret } from "../config/authSecrets.js";
import { criarLimitador } from "../services/assistenteIa.js";
import { AUDIT_TYPES, registrarAuditoria } from "../services/auditService.js";
import {
    MAX_COMENTARIO, agoraSP, calendarioHabilitado, dataValida, datasDaRepeticao, escaparLike, lembreteValido,
    limparTexto, mencoes, normalizarChecklist, osValida, podeModerar, prioridadeValida, somarDias,
} from "../services/calendarioLogica.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CALENDARIO_ANEXOS_ROOT = path.resolve(__dirname, "../../../uploads/calendario");
const MAX_ANEXO = 10 * 1024 * 1024;
const MAX_ANEXOS_NOTA = 5;
const ANEXO_TIPOS = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".pdf": "application/pdf",
};

const router = Router();
const desligado = (_req, res, next) => (calendarioHabilitado() ? next() : res.status(404).json({ error: "Não encontrado." }));
// O link assinado do anexo é aberto direto pelo navegador (sem cabeçalho de login): fica antes do authMiddleware.
router.get("/anexos/:id/arquivo", desligado, (req, res, next) => servirAnexo(req, res).catch(next));
router.use(desligado, authMiddleware);

const limiteEscrita = criarLimitador({ max: Number(process.env.WORKSCAPE_PULSE_LIMITE_MINUTO) || 60, janelaMs: 60_000 });
const limiteBusca = criarLimitador({ max: 40, janelaMs: 60_000 });
const limiteAnexo = criarLimitador({ max: 30, janelaMs: 60 * 60_000 });

class Falha extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const falha = (status, msg) => { throw new Falha(status, msg); };
const rota = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) {
        if (e instanceof Falha) return res.status(e.status).json({ error: e.message });
        if (e?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ error: "Calendário ainda não instalado neste banco (falta a migração)." });
        console.error("[calendario]", e?.message);
        res.status(500).json({ error: "Não foi possível concluir. Tente de novo." });
    }
};
const limitar = (limitador) => (req, res, next) => {
    const r = limitador(`${req.user.id}`);
    if (!r.ok) return res.status(429).json({ error: `Muitas ações seguidas. Tente em ${r.tentarEmSeg} s.` });
    next();
};
const idValido = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null; };
const emp = (req) => Number(req.user.empresa_id);
// Sempre fora da transação: a auditoria pode criar a própria tabela (DDL faz commit implícito no MariaDB).
const auditar = (req, acao, entidadeId, extra = {}) => registrarAuditoria({
    usuario: req.user, empresaId: emp(req), acao, entidade: "calendario_nota", entidadeId, tipo: AUDIT_TYPES.AGENDA, origem: "WORKSPACE", req, ...extra,
}).catch((e) => console.error("[calendario] auditoria:", e?.message));

// Tempo real: só metadados (data e id) vão para a sala da empresa; quem está vendo o dia busca o conteúdo pela API.
const cacheMes = new Map();
function avisar(req, datas, tipo, notaId) {
    const io = req.app.get("io");
    for (const data of new Set(datas.filter(Boolean))) {
        cacheMes.delete(`${emp(req)}:${data.slice(0, 7)}`);
        io?.to(`empresa_${emp(req)}`).emit("calendario:mudou", { data, tipo, notaId, por: req.user.id });
    }
}

const SQL_NOTA = `
    SELECT n.*, DATE_FORMAT(n.data_operacional, '%Y-%m-%d') AS data,
           DATE_FORMAT(n.lembrete_em, '%Y-%m-%dT%H:%i') AS lembrete,
           u.nome AS autor_nome, u.avatar AS autor_avatar, s.nome AS autor_setor,
           ue.nome AS editor_nome, ux.nome AS excluidor_nome,
           (SELECT COUNT(*) FROM calendario_comentarios c WHERE c.nota_id = n.id AND c.excluido_em IS NULL) AS total_comentarios
    FROM calendario_notas n
    LEFT JOIN usuarios u ON u.id = n.autor_id
    LEFT JOIN setores s ON s.id = n.setor_id
    LEFT JOIN usuarios ue ON ue.id = n.editado_por
    LEFT JOIN usuarios ux ON ux.id = n.excluido_por`;

async function buscarNota(req, id, { lock = false, conn = db } = {}) {
    const [r] = await conn.query(`SELECT * FROM calendario_notas WHERE id = ? AND empresa_id = ? AND excluido_em IS NULL${lock ? " FOR UPDATE" : ""}`, [id, emp(req)]);
    if (!r[0]) falha(404, "Anotação não encontrada.");
    return r[0];
}
const ehAutor = (req, n) => Number(n.autor_id) === Number(req.user.id);

const assinar = (id, exp) => crypto.createHmac("sha256", getJwtSecret()).update(`calendario-anexo:${id}:${exp}`).digest("base64url");
const urlAnexo = (id) => { const exp = Math.floor(Date.now() / 1000) + 3600; return `/api/calendario-colaborativo/anexos/${id}/arquivo?e=${exp}&t=${assinar(id, exp)}`; };

/** Monta as anotações com autor, ciência, checklist e anexos, em poucas consultas. */
async function montar(req, linhas) {
    if (!linhas.length) return [];
    const ids = linhas.map((n) => n.id);
    const [[ciencias], [checks], [anexos]] = await Promise.all([
        db.query("SELECT ci.nota_id, ci.usuario_id, u.nome FROM calendario_ciencias ci LEFT JOIN usuarios u ON u.id = ci.usuario_id WHERE ci.nota_id IN (?) ORDER BY ci.criado_em", [ids]),
        db.query("SELECT nota_id, item, marcado_por FROM calendario_checks WHERE nota_id IN (?)", [ids]),
        db.query("SELECT id, nota_id, nome, mime, tamanho FROM calendario_anexos WHERE nota_id IN (?) AND excluido_em IS NULL ORDER BY id", [ids]),
    ]);
    const mod = podeModerar(req.user);
    return linhas.map((n) => {
        // Apagada: fica só o aviso de quem apagou e quando (o texto continua no banco e na auditoria, não na tela).
        if (n.excluido_em) {
            return {
                id: n.id, data: n.data, excluida: true, excluidaEm: n.excluido_em,
                excluidaPor: { id: n.excluido_por, nome: n.excluidor_nome || "Usuário removido" },
                autor: { id: n.autor_id, nome: n.autor_nome || "Usuário removido", avatar: n.autor_avatar || null, setor: n.autor_setor || null },
                criadoEm: n.criado_em,
            };
        }
        const meus = ciencias.filter((c) => c.nota_id === n.id);
        const autor = Number(n.autor_id) === Number(req.user.id);
        return {
            id: n.id, data: n.data, conteudo: n.conteudo, prioridade: n.prioridade, os: n.os_numero,
            fixada: !!n.fixada, lembrete: n.lembrete, editada: !!n.editada, versao: n.versao,
            editadaPor: n.editado_por ? { id: n.editado_por, nome: n.editor_nome || "Usuário removido" } : null, editadaEm: n.editado_em,
            criadoEm: n.criado_em, atualizadoEm: n.atualizado_em, serieId: n.serie_id,
            autor: { id: n.autor_id, nome: n.autor_nome || "Usuário removido", avatar: n.autor_avatar || null, setor: n.autor_setor || null },
            comentarios: Number(n.total_comentarios || 0),
            ciencias: meus.map((c) => ({ id: c.usuario_id, nome: c.nome })),
            euCiente: meus.some((c) => Number(c.usuario_id) === Number(req.user.id)),
            checklistTotal: n.checklist_total,
            checks: checks.filter((c) => c.nota_id === n.id).map((c) => c.item),
            anexos: anexos.filter((a) => a.nota_id === n.id).map((a) => ({ id: a.id, nome: a.nome, mime: a.mime, tamanho: a.tamanho, url: urlAnexo(a.id) })),
            podeEditar: autor, podeExcluir: autor || mod, podeFixar: autor || mod,
        };
    });
}
async function notaCompleta(req, id) {
    const [r] = await db.query(`${SQL_NOTA} WHERE n.id = ? AND n.empresa_id = ? AND n.excluido_em IS NULL`, [id, emp(req)]);
    return (await montar(req, r))[0] || null;
}

/** Valida o corpo de criação/edição. */
function lerCorpo(body, { parcial = false } = {}) {
    const out = {};
    if (!parcial || body.conteudo !== undefined) {
        const t = limparTexto(body.conteudo);
        if (t === null) falha(400, "A anotação passa de 8.000 caracteres.");
        if (!t) falha(400, "Escreva alguma coisa na anotação.");
        Object.assign(out, normalizarChecklist(t));
    }
    if (!parcial || body.prioridade !== undefined) {
        out.prioridade = prioridadeValida(body.prioridade ?? "normal");
        if (!out.prioridade) falha(400, "Prioridade inválida.");
    }
    if (!parcial || body.os !== undefined) {
        out.os = osValida(body.os);
        if (out.os === undefined) falha(400, "Número da OS inválido (só números).");
    }
    if (!parcial || body.lembrete !== undefined) {
        out.lembrete = lembreteValido(body.lembrete);
        if (out.lembrete === undefined) falha(400, "Horário do lembrete inválido.");
    }
    return out;
}

/** Só avisa pessoas da mesma empresa. */
async function avisarMencoes(req, texto, nota) {
    const ids = mencoes(texto).filter((id) => id !== Number(req.user.id));
    if (!ids.length) return;
    const [ok] = await db.query("SELECT id FROM usuarios WHERE id IN (?) AND empresa_id = ? AND deletado_em IS NULL", [ids, emp(req)]);
    const io = req.app.get("io");
    for (const u of ok) io?.to(`user_${u.id}`).emit("calendario:mencao", { notaId: nota.id, data: nota.data, por: { id: req.user.id, nome: req.user.nome } });
}

// ---------- leitura ----------

router.get("/status", rota(async (req, res) => {
    res.json({ enabled: true, podeModerar: podeModerar(req.user), eu: { id: req.user.id, nome: req.user.nome } });
}));

/** Contadores do mês (o conteúdo de cada dia só vem quando o dia é aberto). Cache curto por empresa+mês. */
router.get("/mes", rota(async (req, res) => {
    const mes = String(req.query.mes || "");
    if (!/^\d{4}-\d{2}$/.test(mes) || !dataValida(`${mes}-01`)) falha(400, "Mês inválido.");
    const chave = `${emp(req)}:${mes}`;
    const c = cacheMes.get(chave);
    if (c && Date.now() - c.em < 30_000) return res.json({ mes, dias: c.dias });
    const [r] = await db.query(`
        SELECT DATE_FORMAT(n.data_operacional, '%Y-%m-%d') AS data, COUNT(*) AS total,
               SUM(n.prioridade = 'urgente') AS urgentes, SUM(n.prioridade = 'importante') AS importantes, SUM(n.fixada) AS fixadas,
               SUM(n.checklist_total > (SELECT COUNT(*) FROM calendario_checks k WHERE k.nota_id = n.id)) AS pendentes
        FROM calendario_notas n
        WHERE n.empresa_id = ? AND n.data_operacional BETWEEN ? AND LAST_DAY(?) AND n.excluido_em IS NULL
        GROUP BY n.data_operacional`, [emp(req), `${mes}-01`, `${mes}-01`]);
    const dias = Object.fromEntries(r.map((d) => [d.data, {
        total: Number(d.total), urgentes: Number(d.urgentes), importantes: Number(d.importantes), fixadas: Number(d.fixadas), pendentes: Number(d.pendentes),
    }]));
    cacheMes.set(chave, { em: Date.now(), dias });
    if (cacheMes.size > 500) cacheMes.delete(cacheMes.keys().next().value);
    res.json({ mes, dias });
}));

router.get("/dia/:data", rota(async (req, res) => {
    const data = dataValida(req.params.data);
    if (!data) falha(400, "Data inválida.");
    const [r] = await db.query(`${SQL_NOTA}
        WHERE n.empresa_id = ? AND n.data_operacional = ?
        ORDER BY n.excluido_em IS NOT NULL, n.fixada DESC, FIELD(n.prioridade, 'urgente', 'importante', 'normal'), n.criado_em, n.id
        LIMIT 300`, [emp(req), data]);
    res.json({ data, notas: await montar(req, r) });
}));

router.get("/notas/:id", rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await notaCompleta(req, id);
    if (!n) falha(404, "Anotação não encontrada.");
    res.json(n);
}));

router.get("/notas/:id/historico", rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    await buscarNota(req, id);
    const [r] = await db.query(`SELECT e.versao, e.conteudo, e.prioridade, e.os_numero AS os, e.criado_em AS em, u.nome AS editor
        FROM calendario_edicoes e LEFT JOIN usuarios u ON u.id = e.editor_id WHERE e.nota_id = ? ORDER BY e.versao DESC LIMIT 50`, [id]);
    res.json({ versoes: r });
}));

/** Pessoas da empresa para @menção. */
router.get("/pessoas", rota(async (req, res) => {
    const [r] = await db.query(`SELECT u.id, u.nome, u.avatar, s.nome AS setor FROM usuarios u LEFT JOIN setores s ON s.id = u.setor_id
        WHERE u.empresa_id = ? AND u.deletado_em IS NULL ORDER BY u.nome LIMIT 500`, [emp(req)]);
    res.json({ pessoas: r });
}));

/** Busca no histórico: texto, período, autor, setor, prioridade, OS e pendências. Paginada (30 por página). */
router.get("/buscar", limitar(limiteBusca), rota(async (req, res) => {
    const q = limparTexto(req.query.q || "", 100);
    if (q === null) falha(400, "Busca longa demais.");
    const onde = ["n.empresa_id = ?", "n.excluido_em IS NULL"];
    const args = [emp(req)];
    if (q) {
        const os = /^#?\d{1,12}$/.test(q) ? q.replace("#", "") : null;
        onde.push(`(n.conteudo LIKE ? OR u.nome LIKE ?${os ? " OR n.os_numero = ?" : ""})`);
        args.push(`%${escaparLike(q)}%`, `%${escaparLike(q)}%`, ...(os ? [os] : []));
    }
    const de = req.query.de ? dataValida(req.query.de) : null;
    const ate = req.query.ate ? dataValida(req.query.ate) : null;
    if ((req.query.de && !de) || (req.query.ate && !ate)) falha(400, "Período inválido.");
    if (de) { onde.push("n.data_operacional >= ?"); args.push(de); }
    if (ate) { onde.push("n.data_operacional <= ?"); args.push(ate); }
    if (req.query.autor) { const a = idValido(req.query.autor); if (!a) falha(400, "Autor inválido."); onde.push("n.autor_id = ?"); args.push(a); }
    if (req.query.setor) { const s = idValido(req.query.setor); if (!s) falha(400, "Setor inválido."); onde.push("n.setor_id = ?"); args.push(s); }
    if (req.query.prioridade) { const p = prioridadeValida(req.query.prioridade); if (!p) falha(400, "Prioridade inválida."); onde.push("n.prioridade = ?"); args.push(p); }
    if (req.query.os) { const o = osValida(req.query.os); if (!o) falha(400, "OS inválida."); onde.push("n.os_numero = ?"); args.push(o); }
    if (req.query.pendentes === "1") onde.push("n.checklist_total > (SELECT COUNT(*) FROM calendario_checks k WHERE k.nota_id = n.id)");
    const pagina = Math.min(200, Math.max(1, Number.parseInt(req.query.pagina, 10) || 1));
    const [r] = await db.query(`${SQL_NOTA} WHERE ${onde.join(" AND ")}
        ORDER BY n.data_operacional DESC, n.id DESC LIMIT 31 OFFSET ?`, [...args, (pagina - 1) * 30]);
    res.json({ pagina, temMais: r.length > 30, notas: await montar(req, r.slice(0, 30)) });
}));

// ---------- escrita ----------

router.post("/notas", limitar(limiteEscrita), rota(async (req, res) => {
    const data = dataValida(req.body?.data);
    if (!data) falha(400, "Data inválida.");
    const c = lerCorpo(req.body || {});
    const repetir = ["diario", "semanal", "mensal"].includes(req.body?.repetir) ? req.body.repetir : "";
    const extras = repetir ? datasDaRepeticao(data, repetir, req.body?.vezes) : [];
    const conn = await db.getConnection();
    let id;
    try {
        await conn.beginTransaction();
        const inserir = async (d, serie) => {
            const [r] = await conn.query(`INSERT INTO calendario_notas
                (empresa_id, data_operacional, autor_id, setor_id, conteudo, prioridade, os_numero, lembrete_em, checklist_total, serie_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [emp(req), d, req.user.id, req.user.setor_id || null, c.texto, c.prioridade, c.os, d === data ? c.lembrete : null, c.total, serie]);
            if (c.marcados.length) await conn.query("INSERT INTO calendario_checks (nota_id, item, marcado_por) VALUES ?", [c.marcados.map((i) => [r.insertId, i, req.user.id])]);
            return r.insertId;
        };
        id = await inserir(data, null);
        if (extras.length) {
            await conn.query("UPDATE calendario_notas SET serie_id = ? WHERE id = ?", [id, id]);
            for (const d of extras) await inserir(d, id);
        }
        await conn.query("DELETE FROM calendario_rascunhos WHERE usuario_id = ? AND data_operacional = ?", [req.user.id, data]);
        await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    auditar(req, "CALENDARIO_NOTA_CRIADA", id, { valorNovo: { data, prioridade: c.prioridade, os: c.os, repeticoes: extras.length } });
    const nota = await notaCompleta(req, id);
    avisar(req, [data, ...extras], "criada", id);
    avisarMencoes(req, c.texto, nota).catch(() => {});
    res.status(201).json(nota);
}));

/** Edição com controle de versão: quem editou com uma versão velha recebe 409 e a versão atual. Só o autor edita. */
router.put("/notas/:id", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const versao = Number(req.body?.versao);
    if (!Number.isInteger(versao)) falha(400, "Versão ausente.");
    const c = lerCorpo(req.body || {}, { parcial: true });
    const conn = await db.getConnection();
    let atual;
    try {
        await conn.beginTransaction();
        atual = await buscarNota(req, id, { lock: true, conn });
        if (!ehAutor(req, atual)) falha(403, "Só quem escreveu pode editar esta anotação.");
        if (atual.versao !== versao) {
            await conn.rollback();
            return res.status(409).json({ error: "Alguém alterou esta anotação antes de você. Veja a versão atual.", atual: await notaCompleta(req, id) });
        }
        await conn.query("INSERT INTO calendario_edicoes (nota_id, versao, conteudo, prioridade, os_numero, editor_id) VALUES (?, ?, ?, ?, ?, ?)",
            [id, atual.versao, atual.conteudo, atual.prioridade, atual.os_numero, req.user.id]);
        const novo = {
            conteudo: c.texto ?? atual.conteudo, prioridade: c.prioridade ?? atual.prioridade,
            os_numero: c.os !== undefined ? c.os : atual.os_numero,
            lembrete_em: c.lembrete !== undefined ? c.lembrete : atual.lembrete_em,
            checklist_total: c.total ?? atual.checklist_total,
        };
        await conn.query(`UPDATE calendario_notas SET conteudo = ?, prioridade = ?, os_numero = ?, lembrete_em = ?,
            lembrete_enviado = IF(? <=> lembrete_em, lembrete_enviado, 0), checklist_total = ?, versao = versao + 1, editada = 1,
            editado_por = ?, editado_em = NOW() WHERE id = ?`,
        [novo.conteudo, novo.prioridade, novo.os_numero, novo.lembrete_em, novo.lembrete_em, novo.checklist_total, req.user.id, id]);
        await conn.query("DELETE FROM calendario_checks WHERE nota_id = ? AND item >= ?", [id, novo.checklist_total]);
        if (c.marcados?.length) await conn.query("INSERT IGNORE INTO calendario_checks (nota_id, item, marcado_por) VALUES ?", [c.marcados.map((i) => [id, i, req.user.id])]);
        await conn.commit();
        auditar(req, "CALENDARIO_NOTA_EDITADA", id, { valorAnterior: { versao: atual.versao, prioridade: atual.prioridade }, valorNovo: { versao: atual.versao + 1, prioridade: novo.prioridade } });
    } catch (e) { try { await conn.rollback(); } catch { /* já encerrada */ } throw e; } finally { conn.release(); }
    const nota = await notaCompleta(req, id);
    avisar(req, [nota.data], "editada", id);
    if (c.texto) avisarMencoes(req, c.texto, nota).catch(() => {});
    res.json(nota);
}));

/** Exclusão lógica: o autor apaga a sua; admin/coordenação modera as dos outros. */
router.delete("/notas/:id", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    if (!ehAutor(req, n) && !podeModerar(req.user)) falha(403, "Você só pode excluir as suas anotações.");
    await db.query("UPDATE calendario_notas SET excluido_em = NOW(), excluido_por = ? WHERE id = ? AND excluido_em IS NULL", [req.user.id, id]);
    const [[d]] = await db.query("SELECT DATE_FORMAT(data_operacional, '%Y-%m-%d') AS data FROM calendario_notas WHERE id = ?", [id]);
    auditar(req, ehAutor(req, n) ? "CALENDARIO_NOTA_EXCLUIDA" : "CALENDARIO_NOTA_MODERADA", id, { valorAnterior: { autor: n.autor_id, conteudo: n.conteudo.slice(0, 500) }, nivel: ehAutor(req, n) ? "normal" : "important" });
    avisar(req, [d?.data], "excluida", id);
    res.json({ ok: true });
}));

router.post("/notas/:id/fixar", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    if (!ehAutor(req, n) && !podeModerar(req.user)) falha(403, "Só quem escreveu ou a coordenação fixa anotações.");
    const fixada = n.fixada ? 0 : 1;
    await db.query("UPDATE calendario_notas SET fixada = ?, fixada_por = ? WHERE id = ?", [fixada, fixada ? req.user.id : null, id]);
    auditar(req, fixada ? "CALENDARIO_NOTA_FIXADA" : "CALENDARIO_NOTA_DESAFIXADA", id);
    const nota = await notaCompleta(req, id);
    avisar(req, [nota.data], "fixada", id);
    res.json(nota);
}));

/** "Ciente": qualquer pessoa marca/desmarca a própria ciência. */
router.post("/notas/:id/ciencia", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    await buscarNota(req, id);
    const [r] = await db.query("DELETE FROM calendario_ciencias WHERE nota_id = ? AND usuario_id = ?", [id, req.user.id]);
    if (!r.affectedRows) await db.query("INSERT IGNORE INTO calendario_ciencias (nota_id, usuario_id) VALUES (?, ?)", [id, req.user.id]);
    const nota = await notaCompleta(req, id);
    avisar(req, [nota.data], "ciencia", id);
    res.json(nota);
}));

/** Marcar item de checklist: qualquer pessoa (é tarefa do dia), sem mexer no texto do autor. */
router.post("/notas/:id/checks/:item", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    const item = Number(req.params.item);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    if (!Number.isInteger(item) || item < 0 || item >= n.checklist_total) falha(400, "Item inválido.");
    const [r] = await db.query("DELETE FROM calendario_checks WHERE nota_id = ? AND item = ?", [id, item]);
    if (!r.affectedRows) await db.query("INSERT IGNORE INTO calendario_checks (nota_id, item, marcado_por) VALUES (?, ?, ?)", [id, item, req.user.id]);
    const nota = await notaCompleta(req, id);
    avisar(req, [nota.data], "checklist", id);
    res.json(nota);
}));

/** Copiar para outra data: vira uma anotação nova de quem copiou (a original não muda). */
router.post("/notas/:id/copiar", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    const data = dataValida(req.body?.data);
    if (!id) falha(404, "Anotação não encontrada.");
    if (!data) falha(400, "Data inválida.");
    const n = await buscarNota(req, id);
    const [r] = await db.query(`INSERT INTO calendario_notas (empresa_id, data_operacional, autor_id, setor_id, conteudo, prioridade, os_numero, checklist_total, origem_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [emp(req), data, req.user.id, req.user.setor_id || null, n.conteudo, n.prioridade, n.os_numero, n.checklist_total, id]);
    auditar(req, "CALENDARIO_NOTA_COPIADA", r.insertId, { valorNovo: { origem: id, data } });
    avisar(req, [data], "criada", r.insertId);
    res.status(201).json(await notaCompleta(req, r.insertId));
}));

/** Mover para outra data (ou para o dia seguinte, sem data no corpo). Só o autor ou a coordenação. */
router.post("/notas/:id/mover", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    if (!ehAutor(req, n) && !podeModerar(req.user)) falha(403, "Só quem escreveu ou a coordenação move a anotação.");
    const [[d]] = await db.query("SELECT DATE_FORMAT(data_operacional, '%Y-%m-%d') AS data FROM calendario_notas WHERE id = ?", [id]);
    const destino = req.body?.data ? dataValida(req.body.data) : somarDias(d.data, 1);
    if (!destino) falha(400, "Data inválida.");
    if (destino === d.data) return res.json(await notaCompleta(req, id));
    await db.query("UPDATE calendario_notas SET data_operacional = ?, versao = versao + 1 WHERE id = ?", [destino, id]);
    auditar(req, "CALENDARIO_NOTA_MOVIDA", id, { valorAnterior: { data: d.data }, valorNovo: { data: destino } });
    avisar(req, [d.data, destino], "movida", id);
    res.json(await notaCompleta(req, id));
}));

// ---------- comentários ----------

router.get("/notas/:id/comentarios", rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    await buscarNota(req, id);
    const [r] = await db.query(`SELECT c.id, c.texto, c.criado_em AS em, c.autor_id, c.excluido_em, c.excluido_por, u.nome, u.avatar, s.nome AS setor, ux.nome AS excluidor_nome
        FROM calendario_comentarios c LEFT JOIN usuarios u ON u.id = c.autor_id LEFT JOIN setores s ON s.id = u.setor_id
        LEFT JOIN usuarios ux ON ux.id = c.excluido_por
        WHERE c.nota_id = ? ORDER BY c.id LIMIT 200`, [id]);
    const mod = podeModerar(req.user);
    res.json({ comentarios: r.map((c) => {
        const autor = { id: c.autor_id, nome: c.nome || "Usuário removido", avatar: c.avatar, setor: c.setor };
        if (c.excluido_em) return { id: c.id, texto: "", em: c.em, autor, excluido: true, excluidoEm: c.excluido_em, excluidoPor: { id: c.excluido_por, nome: c.excluidor_nome || "Usuário removido" }, podeExcluir: false };
        return { id: c.id, texto: c.texto, em: c.em, autor, podeExcluir: mod || Number(c.autor_id) === Number(req.user.id) };
    }) });
}));

router.post("/notas/:id/comentarios", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    const texto = limparTexto(req.body?.texto, MAX_COMENTARIO);
    if (texto === null) falha(400, "Comentário longo demais.");
    if (!texto) falha(400, "Escreva o comentário.");
    const [r] = await db.query("INSERT INTO calendario_comentarios (nota_id, empresa_id, autor_id, texto) VALUES (?, ?, ?, ?)", [id, emp(req), req.user.id, texto]);
    const [[d]] = await db.query("SELECT DATE_FORMAT(data_operacional, '%Y-%m-%d') AS data FROM calendario_notas WHERE id = ?", [id]);
    avisar(req, [d.data], "comentario", id);
    avisarMencoes(req, texto, { id, data: d.data }).catch(() => {});
    if (Number(n.autor_id) !== Number(req.user.id)) {
        req.app.get("io")?.to(`user_${n.autor_id}`).emit("calendario:comentario", { notaId: id, data: d.data, por: { id: req.user.id, nome: req.user.nome } });
    }
    res.status(201).json({ id: r.insertId });
}));

router.delete("/comentarios/:id", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Comentário não encontrado.");
    const [r] = await db.query(`SELECT c.*, DATE_FORMAT(n.data_operacional, '%Y-%m-%d') AS data FROM calendario_comentarios c
        JOIN calendario_notas n ON n.id = c.nota_id WHERE c.id = ? AND c.empresa_id = ? AND c.excluido_em IS NULL`, [id, emp(req)]);
    const c = r[0];
    if (!c) falha(404, "Comentário não encontrado.");
    const dono = Number(c.autor_id) === Number(req.user.id);
    if (!dono && !podeModerar(req.user)) falha(403, "Você só pode excluir os seus comentários.");
    await db.query("UPDATE calendario_comentarios SET excluido_em = NOW(), excluido_por = ? WHERE id = ?", [req.user.id, id]);
    if (!dono) auditar(req, "CALENDARIO_COMENTARIO_MODERADO", c.nota_id, { valorAnterior: { comentario: id, autor: c.autor_id, texto: c.texto.slice(0, 500) }, nivel: "important" });
    avisar(req, [c.data], "comentario", c.nota_id);
    res.json({ ok: true });
}));

// ---------- rascunho (salvo sozinho enquanto a pessoa escreve) ----------

router.get("/rascunho/:data", rota(async (req, res) => {
    const data = dataValida(req.params.data);
    if (!data) falha(400, "Data inválida.");
    const [r] = await db.query("SELECT conteudo, atualizado_em AS em FROM calendario_rascunhos WHERE usuario_id = ? AND data_operacional = ?", [req.user.id, data]);
    res.json({ rascunho: r[0] || null });
}));
router.put("/rascunho/:data", limitar(criarLimitador({ max: 120, janelaMs: 60_000 })), rota(async (req, res) => {
    const data = dataValida(req.params.data);
    if (!data) falha(400, "Data inválida.");
    const t = limparTexto(req.body?.conteudo);
    if (t === null) falha(400, "Rascunho longo demais.");
    if (!t) await db.query("DELETE FROM calendario_rascunhos WHERE usuario_id = ? AND data_operacional = ?", [req.user.id, data]);
    else await db.query(`INSERT INTO calendario_rascunhos (usuario_id, data_operacional, empresa_id, conteudo) VALUES (?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE conteudo = VALUES(conteudo)`, [req.user.id, data, emp(req), t]);
    res.json({ ok: true });
}));

// ---------- anexos ----------

const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _f, cb) => {
            const d = path.join(CALENDARIO_ANEXOS_ROOT, String(new Date().getFullYear()));
            fs.mkdirSync(d, { recursive: true });
            cb(null, d);
        },
        filename: (_req, f, cb) => cb(null, `${crypto.randomBytes(16).toString("hex")}${path.extname(f.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: MAX_ANEXO, files: 1 },
});
const apagar = (f) => { try { if (f?.path) fs.unlinkSync(f.path); } catch { /* já não existe */ } };
function assinaturaOk(caminho, ext) {
    const fd = fs.openSync(caminho, "r");
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    fs.closeSync(fd);
    const h = (...xs) => xs.every((x, i) => b[i] === x);
    switch (ext) {
        case ".png": return h(0x89, 0x50, 0x4e, 0x47);
        case ".jpg": case ".jpeg": return h(0xff, 0xd8, 0xff);
        case ".gif": return h(0x47, 0x49, 0x46, 0x38);
        case ".webp": return b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP";
        case ".pdf": return b.slice(0, 5).toString() === "%PDF-";
        default: return false;
    }
}

router.post("/notas/:id/anexos", limitar(limiteAnexo), rota(async (req, res, next) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anotação não encontrada.");
    const n = await buscarNota(req, id);
    if (!ehAutor(req, n)) falha(403, "Só quem escreveu a anotação anexa arquivos nela.");
    const [[q]] = await db.query("SELECT COUNT(*) AS n FROM calendario_anexos WHERE nota_id = ? AND excluido_em IS NULL", [id]);
    if (q.n >= MAX_ANEXOS_NOTA) falha(400, `No máximo ${MAX_ANEXOS_NOTA} anexos por anotação.`);
    await new Promise((ok, erro) => upload.single("arquivo")(req, res, (e) => (e ? erro(e) : ok())))
        .catch((e) => falha(400, e?.code === "LIMIT_FILE_SIZE" ? "O arquivo passa de 10 MB." : "Falha no envio do arquivo."));
    const f = req.file;
    try {
        if (!f) falha(400, "Escolha um arquivo.");
        const ext = path.extname(f.originalname).toLowerCase();
        const mime = ANEXO_TIPOS[ext];
        if (!mime) falha(400, "Formato não aceito. Use PNG, JPG, WEBP, GIF ou PDF.");
        if (!assinaturaOk(f.path, ext)) falha(400, "O arquivo não parece ser do formato informado.");
        const nome = Buffer.from(f.originalname, "latin1").toString("utf8").replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 200);
        const rel = path.relative(CALENDARIO_ANEXOS_ROOT, f.path).split(path.sep).join("/");
        const [r] = await db.query("INSERT INTO calendario_anexos (nota_id, empresa_id, autor_id, nome, caminho, mime, tamanho) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [id, emp(req), req.user.id, nome, rel, mime, f.size]);
        const nota = await notaCompleta(req, id);
        avisar(req, [nota.data], "anexo", id);
        res.status(201).json({ id: r.insertId, nota });
    } catch (e) { apagar(f); throw e; }
}));

router.delete("/anexos/:id", limitar(limiteEscrita), rota(async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) falha(404, "Anexo não encontrado.");
    const [r] = await db.query("SELECT a.*, n.autor_id AS nota_autor FROM calendario_anexos a JOIN calendario_notas n ON n.id = a.nota_id WHERE a.id = ? AND a.empresa_id = ? AND a.excluido_em IS NULL", [id, emp(req)]);
    const a = r[0];
    if (!a) falha(404, "Anexo não encontrado.");
    if (Number(a.autor_id) !== Number(req.user.id) && !podeModerar(req.user)) falha(403, "Você só pode remover os seus anexos.");
    await db.query("UPDATE calendario_anexos SET excluido_em = NOW() WHERE id = ?", [id]);
    const nota = await notaCompleta(req, a.nota_id);
    if (nota) avisar(req, [nota.data], "anexo", a.nota_id);
    res.json({ ok: true });
}));

/** Serve o anexo pelo link assinado (vale 1 hora). O arquivo fica fora da pasta pública. */
async function servirAnexo(req, res) {
    const id = idValido(req.params.id);
    const exp = Number(req.query.e);
    const t = String(req.query.t || "");
    const esperado = id ? assinar(id, exp) : "";
    if (!id || !Number.isInteger(exp) || exp < Date.now() / 1000 || t.length !== esperado.length
        || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(esperado))) return res.status(403).json({ error: "Link vencido ou inválido." });
    const [r] = await db.query("SELECT * FROM calendario_anexos WHERE id = ? AND excluido_em IS NULL", [id]);
    const a = r[0];
    if (!a) return res.status(404).json({ error: "Anexo não encontrado." });
    const arquivo = path.resolve(CALENDARIO_ANEXOS_ROOT, a.caminho);
    if (!arquivo.startsWith(CALENDARIO_ANEXOS_ROOT + path.sep) || !fs.existsSync(arquivo)) return res.status(404).json({ error: "Anexo não encontrado." });
    res.setHeader("Content-Type", a.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader("Cache-Control", "private, max-age=3600");
    const tipo = a.mime.startsWith("image/") && req.query.baixar !== "1" ? "inline" : "attachment";
    res.setHeader("Content-Disposition", `${tipo}; filename*=UTF-8''${encodeURIComponent(a.nome)}`);
    fs.createReadStream(arquivo).pipe(res);
}

// ---------- tempo real (socket) e lembretes ----------

const presentes = new Map(); // sala -> Map(socketId -> {id, nome})
const salaDoDia = (empresa, data) => `calendario:${empresa}:${data}`;
const listaPresentes = (sala) => {
    const vistos = new Map();
    for (const p of (presentes.get(sala) || new Map()).values()) vistos.set(p.id, p);
    return [...vistos.values()];
};
function sairDaSala(io, socket) {
    const sala = socket.data.calendarioSala;
    if (!sala) return;
    socket.leave(sala);
    presentes.get(sala)?.delete(socket.id);
    if (!presentes.get(sala)?.size) presentes.delete(sala);
    socket.data.calendarioSala = null;
    io.to(sala).emit("calendario:presentes", { data: sala.split(":")[2], pessoas: listaPresentes(sala) });
}

/** Chamado para cada conexão. Só atende quem entrou com token (socket.data.user) e com a chave ligada. */
export function registrarSocketCalendario(io, socket) {
    const usuario = () => (calendarioHabilitado() ? socket.data.user : null);
    let ultimoDigitando = 0;
    socket.on("calendario:entrar", (payload) => {
        const u = usuario();
        const data = dataValida(payload?.data);
        if (!u || !data) return;
        const sala = salaDoDia(Number(u.empresa_id), data);
        if (socket.data.calendarioSala === sala) return;
        sairDaSala(io, socket);
        socket.join(sala);
        socket.data.calendarioSala = sala;
        if (!presentes.has(sala)) presentes.set(sala, new Map());
        presentes.get(sala).set(socket.id, { id: Number(u.id), nome: u.nome });
        io.to(sala).emit("calendario:presentes", { data, pessoas: listaPresentes(sala) });
    });
    socket.on("calendario:sair", () => { if (socket.data.calendarioSala) sairDaSala(io, socket); });
    socket.on("calendario:digitando", (payload) => {
        const u = usuario();
        const sala = socket.data.calendarioSala;
        if (!u || !sala || Date.now() - ultimoDigitando < 1500) return;
        ultimoDigitando = Date.now();
        socket.to(sala).emit("calendario:digitando", { data: sala.split(":")[2], notaId: idValido(payload?.notaId), usuario: { id: Number(u.id), nome: u.nome } });
    });
    socket.on("disconnect", () => { if (socket.data.calendarioSala) sairDaSala(io, socket); });
}

/** A cada minuto, avisa o autor e os mencionados das anotações com lembrete vencido. Só roda com a chave ligada. */
let timerLembretes = null;
export function iniciarLembretesCalendario(io) {
    if (timerLembretes || !calendarioHabilitado()) return;
    const rodar = async () => {
        if (!calendarioHabilitado()) return;
        try {
            const [r] = await db.query(`SELECT id, empresa_id, autor_id, conteudo, prioridade, DATE_FORMAT(data_operacional, '%Y-%m-%d') AS data
                FROM calendario_notas WHERE lembrete_enviado = 0 AND lembrete_em IS NOT NULL AND lembrete_em <= ? AND excluido_em IS NULL LIMIT 100`, [agoraSP()]);
            for (const n of r) {
                const [u] = await db.query("UPDATE calendario_notas SET lembrete_enviado = 1 WHERE id = ? AND lembrete_enviado = 0", [n.id]);
                if (!u.affectedRows) continue; // outro processo já avisou
                const [ok] = await db.query("SELECT id FROM usuarios WHERE id IN (?) AND empresa_id = ? AND deletado_em IS NULL", [[n.autor_id, ...mencoes(n.conteudo)], n.empresa_id]);
                const resumo = n.conteudo.replace(/@\[([^\]]+)\]\(u:\d+\)/g, "@$1").replace(/[*_=]/g, "").slice(0, 140);
                for (const p of ok) io.to(`user_${p.id}`).emit("calendario:lembrete", { notaId: n.id, data: n.data, prioridade: n.prioridade, resumo });
            }
        } catch (e) {
            if (e?.code !== "ER_NO_SUCH_TABLE") console.error("[calendario] lembretes:", e?.message);
        }
    };
    timerLembretes = setInterval(rodar, 60_000);
    timerLembretes.unref?.();
}

export default router;
