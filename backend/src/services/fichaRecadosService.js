// "Enviar para alguém" na ficha do cliente: recado curto para uma pessoa ou um setor, com o contrato junto.
// Fica guardado por destinatário até ser visto, para chegar também a quem estava com o Workspace fechado.
import dbPadrao from "../db/db.js";
import { usuarioTemModulo } from "./funcoesService.js";

export const EVENTO_RECADO = "ficha:recado";
/** Módulos de quem atende cliente: qualquer um deles libera a ficha (e, por isso, receber um recado com ela). */
export const MODULOS_FICHA = ["chamados", "atendimento", "rede", "agenda", "cobranca", "contratacoes", "roteador"];
const MAX_TEXTO = 300;
const VALIDADE_DIAS = 7;
const LIMITE = 15;
const JANELA_MS = 10 * 60_000;

const erro = (status, mensagem) => Object.assign(new Error(mensagem), { status });
const limpar = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const idValido = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

export async function podeAbrirFicha(usuario) {
    for (const m of MODULOS_FICHA) if (await usuarioTemModulo(usuario, m)) return true;
    return false;
}

export function criarServicoFichaRecados({ db = dbPadrao, podeFicha = podeAbrirFicha, agora = () => Date.now() } = {}) {
    let pronta = null;
    const garantir = () => {
        pronta ??= (async () => {
            await db.query(`CREATE TABLE IF NOT EXISTS ficha_recados (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                empresa_id INT NOT NULL,
                contrato VARCHAR(20) NOT NULL,
                cliente VARCHAR(120) NOT NULL DEFAULT '',
                texto VARCHAR(${MAX_TEXTO}) NOT NULL,
                de_id INT NOT NULL,
                criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
            await db.query(`CREATE TABLE IF NOT EXISTS ficha_recados_destinos (
                recado_id INT NOT NULL,
                usuario_id INT NOT NULL,
                visto_em TIMESTAMP NULL DEFAULT NULL,
                PRIMARY KEY (recado_id, usuario_id),
                KEY idx_usuario (usuario_id, visto_em)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        })().catch((e) => { pronta = null; throw e; });
        return pronta;
    };

    const pessoas = async (empresaId) => {
        const [rows] = await db.query(
            `SELECT u.id, u.nome, u.email, u.perfil, u.setor_id, u.empresa_id, s.nome AS setor
             FROM usuarios u LEFT JOIN setores s ON s.id = u.setor_id
             WHERE u.empresa_id = ? AND u.deletado_em IS NULL ORDER BY u.nome`, [empresaId]);
        const pode = await Promise.all(rows.map((u) => podeFicha(u)));
        return rows.filter((_, i) => pode[i]);
    };
    const envios = new Map();

    return {
        garantirTabelas: garantir,

        /** Pessoas e setores que podem receber (sem quem está enviando). */
        async destinos(empresaId, usuarioId) {
            const lista = (await pessoas(empresaId)).filter((u) => Number(u.id) !== Number(usuarioId));
            const setores = new Map();
            for (const u of lista) if (u.setor_id && u.setor) {
                const s = setores.get(u.setor_id) || { id: u.setor_id, nome: u.setor, pessoas: 0 };
                s.pessoas += 1;
                setores.set(u.setor_id, s);
            }
            return {
                pessoas: lista.map((u) => ({ id: u.id, nome: u.nome, setor: u.setor || "" })),
                setores: [...setores.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
            };
        },

        async enviar(usuario, dados, io) {
            const contrato = String(dados?.contrato ?? "").trim();
            const texto = limpar(dados?.texto, MAX_TEXTO);
            const usuarioId = idValido(dados?.usuarioId), setorId = idValido(dados?.setorId);
            if (!/^\d{1,20}$/.test(contrato)) throw erro(400, "Contrato inválido.");
            if (!texto) throw erro(400, "Escreva o recado.");
            if (!usuarioId === !setorId) throw erro(400, "Escolha uma pessoa ou um setor.");
            const recentes = (envios.get(usuario.id) || []).filter((t) => agora() - t < JANELA_MS);
            if (recentes.length >= LIMITE) throw erro(429, "Muitos recados em pouco tempo. Espere alguns minutos.");
            envios.set(usuario.id, [...recentes, agora()]);

            const todas = await pessoas(usuario.empresa_id);
            const alvos = todas.filter((u) => Number(u.id) !== Number(usuario.id) && (usuarioId ? Number(u.id) === usuarioId : Number(u.setor_id) === setorId));
            if (!alvos.length) throw erro(404, usuarioId ? "Essa pessoa não pode receber a ficha do cliente." : "Ninguém desse setor pode receber a ficha do cliente.");
            await garantir();
            const cliente = limpar(dados?.cliente, 120);
            const [r] = await db.query("INSERT INTO ficha_recados (empresa_id, contrato, cliente, texto, de_id) VALUES (?, ?, ?, ?, ?)", [usuario.empresa_id, contrato, cliente, texto, usuario.id]);
            await db.query("INSERT INTO ficha_recados_destinos (recado_id, usuario_id) VALUES ?", [alvos.map((u) => [r.insertId, u.id])]);
            const de = todas.find((u) => Number(u.id) === Number(usuario.id))?.nome || usuario.nome || "";
            const recado = { id: r.insertId, contrato, cliente, texto, de, criadoEm: new Date(agora()).toISOString() };
            for (const u of alvos) io?.to(`user_${u.id}`).emit(EVENTO_RECADO, { recado });
            return { ok: true, pessoas: alvos.length };
        },

        /** Recados que a pessoa ainda não viu (dos últimos dias), do mais antigo para o mais novo. */
        async pendentes(usuario) {
            await garantir();
            const [rows] = await db.query(
                `SELECT r.id, r.contrato, r.cliente, r.texto, r.criado_em, u.nome AS de
                 FROM ficha_recados_destinos d JOIN ficha_recados r ON r.id = d.recado_id LEFT JOIN usuarios u ON u.id = r.de_id
                 WHERE d.usuario_id = ? AND d.visto_em IS NULL AND r.empresa_id = ? AND r.criado_em > NOW() - INTERVAL ${VALIDADE_DIAS} DAY
                 ORDER BY r.id LIMIT 50`, [usuario.id, usuario.empresa_id]);
            return rows.map((r) => ({ id: r.id, contrato: r.contrato, cliente: r.cliente, texto: r.texto, de: r.de || "", criadoEm: new Date(r.criado_em).toISOString() }));
        },

        async visto(usuario, id) {
            const recado = idValido(id);
            if (!recado) throw erro(400, "Recado inválido.");
            await garantir();
            await db.query("UPDATE ficha_recados_destinos SET visto_em = NOW() WHERE recado_id = ? AND usuario_id = ? AND visto_em IS NULL", [recado, usuario.id]);
        },
    };
}
