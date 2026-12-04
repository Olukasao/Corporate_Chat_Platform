// Acervo: galeria da equipe com artes e vídeos publicados pelo designer. Montado em /api/acervo.
// Quem tem o módulo "acervo" vê e baixa; só os publicadores (ACERVO_PUBLICADORES, padrão "lucas") publicam.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Router } from "express";
import multer from "multer";
import archiver from "archiver";
import db from "../db/db.js";
import authMiddleware from "../middlewares/middleware.js";
import { getJwtSecret } from "../config/authSecrets.js";
import { primeiroNome, usuarioTemModulo } from "../services/funcoesService.js";

const router = Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ACERVO_ROOT = path.resolve(__dirname, "../../../uploads/acervo");

const TIPOS = {
    ".jpg": { tipo: "imagem", mime: "image/jpeg" }, ".jpeg": { tipo: "imagem", mime: "image/jpeg" },
    ".png": { tipo: "imagem", mime: "image/png" }, ".webp": { tipo: "imagem", mime: "image/webp" },
    ".gif": { tipo: "imagem", mime: "image/gif" },
    ".mp4": { tipo: "video", mime: "video/mp4" }, ".m4v": { tipo: "video", mime: "video/mp4" },
    ".mov": { tipo: "video", mime: "video/quicktime" }, ".webm": { tipo: "video", mime: "video/webm" },
};
const MAX_IMAGEM = 40 * 1024 * 1024;
const MAX_VIDEO = 400 * 1024 * 1024;
const MAX_LEGENDA = 2200;
const MAX_MIDIAS = 10; // arquivos por publicação (carrossel)

class Erro extends Error { constructor(status, mensagem) { super(mensagem); this.status = status; } }
const falha = (status, msg) => { throw new Erro(status, msg); };

let schemaPronto = null;
function garantirSchema() {
    schemaPronto ??= (async () => {
        await db.query(`CREATE TABLE IF NOT EXISTS acervo_posts (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            empresa_id INT NULL,
            autor_id INT NOT NULL,
            legenda TEXT NULL,
            tipo VARCHAR(10) NOT NULL,
            caminho VARCHAR(255) NOT NULL,
            mime VARCHAR(80) NOT NULL,
            nome_original VARCHAR(255) NOT NULL,
            tamanho BIGINT NOT NULL DEFAULT 0,
            largura INT NULL,
            altura INT NULL,
            fixado TINYINT(1) NOT NULL DEFAULT 0,
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            deletado_em TIMESTAMP NULL,
            INDEX idx_acervo_lista (empresa_id, deletado_em, fixado, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        await db.query(`CREATE TABLE IF NOT EXISTS acervo_pastas (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            empresa_id INT NULL,
            nome VARCHAR(60) NOT NULL,
            criado_por INT NOT NULL,
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            deletado_em TIMESTAMP NULL,
            INDEX idx_acervo_pastas (empresa_id, deletado_em)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        try {
            await db.query("ALTER TABLE acervo_posts ADD COLUMN pasta_id BIGINT NULL, ADD INDEX idx_acervo_pasta (pasta_id)");
        } catch (e) {
            if (e?.errno !== 1060) throw e; // 1060 = a coluna já existe
        }
        try {
            await db.query("ALTER TABLE acervo_posts ADD COLUMN marca VARCHAR(20) NULL");
        } catch (e) {
            if (e?.errno !== 1060) throw e;
        }
        // Carrossel: a 1ª mídia fica na própria publicação; as demais (2ª em diante) ficam aqui.
        await db.query(`CREATE TABLE IF NOT EXISTS acervo_midias (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            post_id BIGINT NOT NULL,
            ordem INT NOT NULL,
            tipo VARCHAR(10) NOT NULL,
            caminho VARCHAR(255) NOT NULL,
            mime VARCHAR(80) NOT NULL,
            nome_original VARCHAR(255) NOT NULL,
            tamanho BIGINT NOT NULL DEFAULT 0,
            largura INT NULL,
            altura INT NULL,
            INDEX idx_acervo_midias (post_id, ordem)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        await db.query(`CREATE TABLE IF NOT EXISTS acervo_curtidas (
            post_id BIGINT NOT NULL,
            usuario_id INT NOT NULL,
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (post_id, usuario_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    })().catch((e) => { schemaPronto = null; throw e; });
    return schemaPronto;
}

const rota = (fn) => async (req, res) => {
    try {
        await garantirSchema();
        await fn(req, res);
    } catch (e) {
        if (e instanceof Erro) return res.status(e.status).json({ error: e.message });
        if (e instanceof multer.MulterError) return res.status(400).json({ error: e.code === "LIMIT_FILE_SIZE" ? "Arquivo grande demais." : "Falha no envio do arquivo." });
        console.error("[acervo]", e);
        res.status(500).json({ error: "Não foi possível concluir a operação." });
    }
};
const idParam = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) falha(400, "Identificador inválido."); return n; };
const numeroOuNulo = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 && n < 20000 ? n : null; };

// --- links assinados (a tag <img>/<video> não manda o login) -----------------------------

// Empresas do grupo: a publicação pode ser marcada com uma delas (aba própria no Acervo).
const MARCAS = ["acessanet", "projecta"];
const marcaDe = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const m = String(v).trim().toLowerCase();
    if (!MARCAS.includes(m)) falha(400, "Empresa inválida.");
    return m;
};

const assinar = (id, exp) => crypto.createHmac("sha256", getJwtSecret()).update(`acervo:${id}:${exp}`).digest("base64url");
const urlArquivo = (id, exp) => `/api/acervo/arquivos/${id}?e=${exp}&t=${assinar(id, exp)}`;

const urlMidiaExtra = (mid, exp) => `/api/acervo/midias/${mid}?e=${exp}&t=${assinar(`m${mid}`, exp)}`;
const urlZip = (id, exp) => `/api/acervo/posts/${id}/zip?e=${exp}&t=${assinar(`z${id}`, exp)}`;
function conferirLink(req, chave) {
    const exp = Number(req.query.e);
    const t = String(req.query.t || "");
    const esperado = assinar(chave, exp);
    if (!Number.isFinite(exp) || exp < Date.now() / 1000 || t.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(esperado))) falha(403, "Link expirado.");
}
function enviarArquivo(req, res, p) {
    const caminho = path.resolve(ACERVO_ROOT, p.caminho);
    if (!caminho.startsWith(ACERVO_ROOT + path.sep) || !fs.existsSync(caminho)) falha(404, "Arquivo não encontrado.");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", p.mime);
    res.setHeader("Cache-Control", "private, max-age=3600");
    const baixar = req.query.d === "1";
    res.setHeader("Content-Disposition", `${baixar ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(p.nome_original)}`);
    res.sendFile(caminho); // sendFile atende Range (vídeo pula para qualquer ponto)
}

router.get("/midias/:mid", rota(async (req, res) => {
    const mid = idParam(req.params.mid);
    conferirLink(req, `m${mid}`);
    const [[p]] = await db.query("SELECT m.caminho, m.mime, m.nome_original FROM acervo_midias m JOIN acervo_posts p ON p.id = m.post_id WHERE m.id = ? AND p.deletado_em IS NULL", [mid]);
    if (!p) falha(404, "Arquivo não encontrado.");
    enviarArquivo(req, res, p);
}));

// Todas as mídias da publicação num .zip.
router.get("/posts/:id/zip", rota(async (req, res) => {
    const id = idParam(req.params.id);
    conferirLink(req, `z${id}`);
    const [[post]] = await db.query("SELECT id, caminho, nome_original, legenda FROM acervo_posts WHERE id = ? AND deletado_em IS NULL", [id]);
    if (!post) falha(404, "Publicação não encontrada.");
    const [extras] = await db.query("SELECT caminho, nome_original FROM acervo_midias WHERE post_id = ? ORDER BY ordem", [id]);
    const usados = new Set();
    const unico = (n) => {
        const base = path.basename(n);
        let nome = base, i = 2;
        while (usados.has(nome.toLowerCase())) nome = `${path.basename(base, path.extname(base))} (${i++})${path.extname(base)}`;
        usados.add(nome.toLowerCase());
        return nome;
    };
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`acervo-${id}.zip`)}`);
    const zip = archiver("zip", { store: true }); // imagens e vídeos já são comprimidos
    zip.on("error", () => res.destroy());
    zip.pipe(res);
    for (const m of [post, ...extras]) {
        const caminho = path.resolve(ACERVO_ROOT, m.caminho);
        if (caminho.startsWith(ACERVO_ROOT + path.sep) && fs.existsSync(caminho)) zip.file(caminho, { name: unico(m.nome_original) });
    }
    await zip.finalize();
}));

router.get("/arquivos/:id", rota(async (req, res) => {
    const id = idParam(req.params.id);
    conferirLink(req, id);
    const [[p]] = await db.query("SELECT caminho, mime, nome_original FROM acervo_posts WHERE id = ? AND deletado_em IS NULL", [id]);
    if (!p) falha(404, "Arquivo não encontrado.");
    enviarArquivo(req, res, p);
}));

// --- daqui para baixo exige login e o módulo Acervo -----------------------------------------

router.use(authMiddleware);
router.use(async (req, res, next) => {
    try {
        if (!(await usuarioTemModulo(req.user, "acervo"))) return res.status(403).json({ error: "Sem acesso ao Acervo." });
        next();
    } catch (e) {
        console.error("[acervo] permissão:", e?.message);
        res.status(500).json({ error: "Não foi possível concluir a operação." });
    }
});

const publicadores = () => String(process.env.ACERVO_PUBLICADORES || "lucas").split(",").map((s) => primeiroNome(s)).filter(Boolean);
const podePublicar = (user) => publicadores().includes(primeiroNome(user?.nome));

router.get("/eu", rota(async (req, res) => {
    res.json({ podePublicar: podePublicar(req.user), nome: req.user.nome });
}));

const linhaParaItem = (r, user, exp, extras = []) => ({
    id: Number(r.id),
    tipo: r.tipo,
    legenda: r.legenda || "",
    autor: { id: r.autor_id, nome: r.autor_nome || "Equipe" },
    criadoEm: r.criado_em,
    atualizadoEm: r.atualizado_em,
    fixado: !!r.fixado,
    pastaId: r.pasta_id == null ? null : Number(r.pasta_id),
    marca: r.marca || null,
    largura: r.largura,
    altura: r.altura,
    tamanho: Number(r.tamanho),
    nomeOriginal: r.nome_original,
    url: urlArquivo(r.id, exp),
    urlDownload: `${urlArquivo(r.id, exp)}&d=1`,
    // carrossel: a 1ª mídia é a da própria publicação, as outras vêm de acervo_midias
    midias: [
        { id: 0, tipo: r.tipo, url: urlArquivo(r.id, exp), urlDownload: `${urlArquivo(r.id, exp)}&d=1`, nomeOriginal: r.nome_original, tamanho: Number(r.tamanho), largura: r.largura, altura: r.altura },
        ...extras.map((m) => ({
            id: Number(m.id), tipo: m.tipo, url: urlMidiaExtra(m.id, exp), urlDownload: `${urlMidiaExtra(m.id, exp)}&d=1`,
            nomeOriginal: m.nome_original, tamanho: Number(m.tamanho), largura: m.largura, altura: m.altura,
        })),
    ],
    urlZip: extras.length ? urlZip(r.id, exp) : null,
    curtidas: Number(r.curtidas || 0),
    curtiu: !!Number(r.curtiu || 0),
    podeEditar: podePublicar(user) || Number(r.autor_id) === Number(user.id),
});

const SELECT = `SELECT p.*, u.nome AS autor_nome,
    (SELECT COUNT(*) FROM acervo_curtidas c WHERE c.post_id = p.id) AS curtidas,
    (SELECT COUNT(*) FROM acervo_curtidas c WHERE c.post_id = p.id AND c.usuario_id = ?) AS curtiu
  FROM acervo_posts p LEFT JOIN usuarios u ON u.id = p.autor_id`;

// --- pastas (um nível; só os publicadores criam, renomeiam e apagam) -----------------------

const nomePasta = (v) => {
    const n = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!n) falha(400, "Dê um nome para a pasta.");
    return n;
};
async function pastaDaEmpresa(req, id) {
    const [[p]] = await db.query("SELECT id, nome FROM acervo_pastas WHERE id = ? AND deletado_em IS NULL AND (empresa_id <=> ?)", [id, req.user.empresa_id ?? null]);
    if (!p) falha(404, "Pasta não encontrada.");
    return p;
}
async function nomeLivre(req, nome, exceto = 0) {
    const [[x]] = await db.query("SELECT id FROM acervo_pastas WHERE nome = ? AND id <> ? AND deletado_em IS NULL AND (empresa_id <=> ?) LIMIT 1", [nome, exceto, req.user.empresa_id ?? null]);
    if (x) falha(409, "Já existe uma pasta com esse nome.");
}
const exigePublicador = (req) => { if (!podePublicar(req.user)) falha(403, "Só o designer organiza as pastas."); };

async function listarPastas(req) {
    const exp = Math.floor(Date.now() / 1000) + 6 * 3600;
    const [rows] = await db.query(
        `SELECT f.id, f.nome, f.criado_em,
            (SELECT COUNT(*) FROM acervo_posts p WHERE p.pasta_id = f.id AND p.deletado_em IS NULL) AS total,
            (SELECT p.id FROM acervo_posts p WHERE p.pasta_id = f.id AND p.deletado_em IS NULL ORDER BY p.fixado DESC, p.id DESC LIMIT 1) AS capa_id,
            (SELECT p.tipo FROM acervo_posts p WHERE p.pasta_id = f.id AND p.deletado_em IS NULL ORDER BY p.fixado DESC, p.id DESC LIMIT 1) AS capa_tipo
         FROM acervo_pastas f WHERE f.deletado_em IS NULL AND (f.empresa_id <=> ?) ORDER BY f.nome`,
        [req.user.empresa_id ?? null],
    );
    return rows.map((r) => ({
        id: Number(r.id), nome: r.nome, total: Number(r.total), criadaEm: r.criado_em,
        capa: r.capa_id ? { tipo: r.capa_tipo, url: urlArquivo(r.capa_id, exp) } : null,
    }));
}

router.get("/pastas", rota(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ itens: await listarPastas(req) });
}));

router.post("/pastas", rota(async (req, res) => {
    exigePublicador(req);
    const nome = nomePasta(req.body?.nome);
    await nomeLivre(req, nome);
    const [r] = await db.query("INSERT INTO acervo_pastas (empresa_id, nome, criado_por) VALUES (?,?,?)", [req.user.empresa_id ?? null, nome, req.user.id]);
    res.status(201).json({ id: Number(r.insertId), nome, total: 0, capa: null });
}));

router.patch("/pastas/:id", rota(async (req, res) => {
    exigePublicador(req);
    const p = await pastaDaEmpresa(req, idParam(req.params.id));
    const nome = nomePasta(req.body?.nome);
    await nomeLivre(req, nome, p.id);
    await db.query("UPDATE acervo_pastas SET nome = ? WHERE id = ?", [nome, p.id]);
    res.json({ id: Number(p.id), nome });
}));

router.delete("/pastas/:id", rota(async (req, res) => {
    exigePublicador(req);
    const p = await pastaDaEmpresa(req, idParam(req.params.id));
    await db.query("UPDATE acervo_posts SET pasta_id = NULL WHERE pasta_id = ?", [p.id]); // as publicações voltam para a raiz
    await db.query("UPDATE acervo_pastas SET deletado_em = NOW() WHERE id = ?", [p.id]);
    res.json({ ok: true });
}));

// Aviso na barra lateral: quantas publicações de OUTRAS pessoas surgiram depois da última que a pessoa viu.
router.get("/novos", rota(async (req, res) => {
    const desde = Math.max(0, Math.floor(Number(req.query.desde)) || 0);
    const [[r]] = await db.query(
        "SELECT COALESCE(MAX(id), 0) AS ultimo, COALESCE(SUM(id > ? AND autor_id <> ? AND deletado_em IS NULL), 0) AS novos FROM acervo_posts WHERE empresa_id <=> ?",
        [desde, req.user.id, req.user.empresa_id ?? null],
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({ ultimoId: Number(r.ultimo), novos: Number(r.novos) });
}));

async function extrasDe(ids) {
    const mapa = new Map();
    if (!ids.length) return mapa;
    const [rows] = await db.query("SELECT * FROM acervo_midias WHERE post_id IN (?) ORDER BY post_id, ordem", [ids]);
    for (const m of rows) {
        const k = Number(m.post_id);
        if (!mapa.has(k)) mapa.set(k, []);
        mapa.get(k).push(m);
    }
    return mapa;
}

router.get("/posts", rota(async (req, res) => {
    const exp = Math.floor(Date.now() / 1000) + 6 * 3600;
    const [rows] = await db.query(
        `${SELECT} WHERE p.deletado_em IS NULL AND (p.empresa_id <=> ?) ORDER BY p.fixado DESC, p.id DESC LIMIT 500`,
        [req.user.id, req.user.empresa_id ?? null],
    );
    // Foto de perfil de cada autor, uma vez só (fica no banco como data URL; repetir em cada publicação pesaria).
    const autores = [...new Set(rows.map((r) => Number(r.autor_id)).filter(Boolean))];
    const avatares = {};
    if (autores.length) {
        try { // a foto é só enfeite: se a consulta falhar, a lista sai igual, sem fotos
            const [us] = await db.query("SELECT id, avatar FROM usuarios WHERE id IN (?)", [autores]);
            for (const u of us) if (typeof u.avatar === "string" && /^(data:image\/|https?:\/\/)/.test(u.avatar)) avatares[u.id] = u.avatar;
        } catch (e) { console.error("[acervo] fotos de perfil:", e?.message); }
    }
    res.setHeader("Cache-Control", "no-store");
    const extras = await extrasDe(rows.map((r) => Number(r.id)));
    res.json({ itens: rows.map((r) => linhaParaItem(r, req.user, exp, extras.get(Number(r.id)))), avatares, expiraEm: exp });
}));

function assinaturaOk(buf, ext) {
    const h = (...b) => b.every((v, i) => buf[i] === v);
    switch (ext) {
        case ".jpg": case ".jpeg": return h(0xff, 0xd8, 0xff);
        case ".png": return h(0x89, 0x50, 0x4e, 0x47);
        case ".gif": return h(0x47, 0x49, 0x46, 0x38);
        case ".webp": return buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP";
        case ".mp4": case ".m4v": case ".mov": return buf.slice(4, 8).toString() === "ftyp";
        case ".webm": return h(0x1a, 0x45, 0xdf, 0xa3);
        default: return false;
    }
}

const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _f, cb) => {
            const d = path.join(ACERVO_ROOT, String(new Date().getFullYear()));
            fs.mkdirSync(d, { recursive: true });
            cb(null, d);
        },
        filename: (_req, f, cb) => cb(null, `${crypto.randomBytes(16).toString("hex")}${path.extname(f.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: MAX_VIDEO, files: MAX_MIDIAS },
});
const apagarArquivo = (f) => { try { if (f?.path) fs.unlinkSync(f.path); } catch { /* já não existe */ } };

router.post("/posts", (req, res, next) => {
    // quem não publica nem chega a gravar o arquivo no disco
    if (!podePublicar(req.user)) return res.status(403).json({ error: "Só o designer publica no Acervo." });
    next();
}, upload.array("arquivo", MAX_MIDIAS), rota(async (req, res) => {
    const arquivos = req.files || [];
    try {
        if (!arquivos.length) falha(400, "Escolha uma imagem ou um vídeo.");
        const lista = arquivos.map((f) => {
            const ext = path.extname(f.originalname).toLowerCase();
            const info = TIPOS[ext];
            if (!info) falha(400, "Formato não aceito. Use JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.");
            const fd = fs.openSync(f.path, "r");
            const cab = Buffer.alloc(16);
            fs.readSync(fd, cab, 0, 16, 0);
            fs.closeSync(fd);
            if (!assinaturaOk(cab, ext)) falha(400, "O arquivo não parece ser do formato informado.");
            if (info.tipo === "imagem" && f.size > MAX_IMAGEM) falha(400, "A imagem passa de 40 MB.");
            return {
                info, f, ext,
                rel: path.relative(ACERVO_ROOT, f.path).split(path.sep).join("/"),
                nome: Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 200) || `arquivo${ext}`,
            };
        });
        // largura/altura chegam como campos repetidos, na mesma ordem dos arquivos
        const medida = (campo, i) => numeroOuNulo([].concat(req.body[campo] ?? [])[i]);
        const legenda = String(req.body.legenda || "").trim().slice(0, MAX_LEGENDA);
        const pastaId = req.body.pastaId ? (await pastaDaEmpresa(req, idParam(req.body.pastaId))).id : null;
        const marca = marcaDe(req.body.marca);
        const [capa, ...resto] = lista;
        const [r] = await db.query(
            "INSERT INTO acervo_posts (empresa_id, autor_id, legenda, tipo, caminho, mime, nome_original, tamanho, largura, altura, pasta_id, marca) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [req.user.empresa_id ?? null, req.user.id, legenda || null, capa.info.tipo, capa.rel, capa.info.mime, capa.nome, capa.f.size, medida("largura", 0), medida("altura", 0), pastaId, marca],
        );
        for (const [n, m] of resto.entries()) {
            await db.query(
                "INSERT INTO acervo_midias (post_id, ordem, tipo, caminho, mime, nome_original, tamanho, largura, altura) VALUES (?,?,?,?,?,?,?,?,?)",
                [r.insertId, n + 1, m.info.tipo, m.rel, m.info.mime, m.nome, m.f.size, medida("largura", n + 1), medida("altura", n + 1)],
            );
        }
        const [[linha]] = await db.query(`${SELECT} WHERE p.id = ?`, [req.user.id, r.insertId]);
        const extras = await extrasDe([Number(r.insertId)]);
        // aviso em tempo real para todo mundo da empresa (menos quem publicou); falha aqui nunca derruba a publicação
        try {
            const io = req.app.get("io");
            if (io && req.user.empresa_id != null) {
                io.to(`empresa_${req.user.empresa_id}`).emit("acervo_novo", {
                    id: Number(r.insertId), autorId: req.user.id, autor: req.user.nome ?? "Designer",
                    legenda: legenda.slice(0, 120), total: lista.length, tipo: capa.info.tipo,
                });
            }
        } catch (e) { console.error("[ACERVO] aviso:", e.message); }
        res.status(201).json(linhaParaItem(linha, req.user, Math.floor(Date.now() / 1000) + 6 * 3600, extras.get(Number(r.insertId))));
    } catch (e) {
        arquivos.forEach(apagarArquivo);
        throw e;
    }
}));

async function postEditavel(req) {
    const id = idParam(req.params.id);
    const [[p]] = await db.query("SELECT id, autor_id, caminho FROM acervo_posts WHERE id = ? AND deletado_em IS NULL AND (empresa_id <=> ?)", [id, req.user.empresa_id ?? null]);
    if (!p) falha(404, "Publicação não encontrada.");
    if (!podePublicar(req.user) && Number(p.autor_id) !== Number(req.user.id)) falha(403, "Só quem publicou pode alterar.");
    return p;
}

router.patch("/posts/:id", rota(async (req, res) => {
    const p = await postEditavel(req);
    const sets = [], vals = [];
    if (req.body.legenda !== undefined) { sets.push("legenda = ?"); vals.push(String(req.body.legenda || "").trim().slice(0, MAX_LEGENDA) || null); }
    if (req.body.fixado !== undefined) { sets.push("fixado = ?"); vals.push(req.body.fixado ? 1 : 0); }
    if (req.body.pastaId !== undefined) {
        const destino = req.body.pastaId === null ? null : (await pastaDaEmpresa(req, idParam(req.body.pastaId))).id;
        sets.push("pasta_id = ?"); vals.push(destino);
    }
    if (req.body.marca !== undefined) { sets.push("marca = ?"); vals.push(marcaDe(req.body.marca)); }
    if (!sets.length) falha(400, "Nada para alterar.");
    await db.query(`UPDATE acervo_posts SET ${sets.join(", ")} WHERE id = ?`, [...vals, p.id]);
    const [[linha]] = await db.query(`${SELECT} WHERE p.id = ?`, [req.user.id, p.id]);
    const extras = await extrasDe([Number(p.id)]);
    res.json(linhaParaItem(linha, req.user, Math.floor(Date.now() / 1000) + 6 * 3600, extras.get(Number(p.id))));
}));

router.delete("/posts/:id", rota(async (req, res) => {
    const p = await postEditavel(req);
    await db.query("UPDATE acervo_posts SET deletado_em = NOW() WHERE id = ?", [p.id]);
    const caminho = path.resolve(ACERVO_ROOT, p.caminho);
    if (caminho.startsWith(ACERVO_ROOT + path.sep)) apagarArquivo({ path: caminho }); // libera o disco
    const [extras] = await db.query("SELECT caminho FROM acervo_midias WHERE post_id = ?", [p.id]);
    for (const m of extras) {
        const c = path.resolve(ACERVO_ROOT, m.caminho);
        if (c.startsWith(ACERVO_ROOT + path.sep)) apagarArquivo({ path: c });
    }
    await db.query("DELETE FROM acervo_midias WHERE post_id = ?", [p.id]);
    res.json({ ok: true });
}));

router.post("/posts/:id/curtir", rota(async (req, res) => {
    const id = idParam(req.params.id);
    const [[p]] = await db.query("SELECT id FROM acervo_posts WHERE id = ? AND deletado_em IS NULL AND (empresa_id <=> ?)", [id, req.user.empresa_id ?? null]);
    if (!p) falha(404, "Publicação não encontrada.");
    const [del] = await db.query("DELETE FROM acervo_curtidas WHERE post_id = ? AND usuario_id = ?", [id, req.user.id]);
    let curtiu = false;
    if (!del.affectedRows) {
        await db.query("INSERT IGNORE INTO acervo_curtidas (post_id, usuario_id) VALUES (?, ?)", [id, req.user.id]);
        curtiu = true;
    }
    const [[c]] = await db.query("SELECT COUNT(*) AS n FROM acervo_curtidas WHERE post_id = ?", [id]);
    res.json({ curtiu, curtidas: Number(c.n) });
}));

export default router;
