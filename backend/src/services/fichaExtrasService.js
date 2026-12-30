// Ficha do cliente: segunda via (boleto e PIX), linha do tempo do contato e anotação da equipe.
// Do SGP é SÓ LEITURA. PIX, linha digitável e links vão para a tela de quem atende e nunca para log.
import dbPadrao from "../db/db.js";
import { consultarContratosUra } from "./sgpCustomerService.js";
import { garantirTabelaTelefones, telefonesDoContrato } from "./clienteLigacaoService.js";
import { ensureAuditLogsTable, parseAuditJson } from "./auditService.js";
import { garantirSchemaPhone } from "./phoneService.js";
import { criarServicoFichaRecados } from "./fichaRecadosService.js";
import { criarServicoTrocasWifi } from "./wifiTrocasService.js";

const POR_PAGINA = 250;
const MAX_PAGINAS = 4;
const MAX_FATURAS = 24;
const FATURAS_CACHE_MS = 60_000;
const TROCAS_CACHE_MS = 60_000;
const DIAS = 180;
const MAX_EVENTOS = 60;
export const MAX_ANOTACAO = 300;

const erro = (status, mensagem) => Object.assign(new Error(mensagem), { status });
const texto = (v) => String(v ?? "").trim();
const dinheiro = (v) => { const n = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const linkSeguro = (v) => (/^https:\/\//.test(texto(v)) ? texto(v) : null);
const contratoValido = (v) => { const c = texto(v); if (!/^\d{1,20}$/.test(c)) throw erro(400, "Contrato inválido."); return c; };
const hojeEmSaoPaulo = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** Faturas em aberto DESTE contrato, da mais antiga para a mais nova. Confere o contrato linha a linha: nunca entrega o PIX de outro cliente. */
export function faturasEmAberto(titulos, contrato, hoje) {
    return (Array.isArray(titulos) ? titulos : [])
        .filter((t) => texto(t?.clienteContrato) === contrato && texto(t?.status).toLowerCase() === "aberto" && !t?.dataCancelamento)
        .map((t) => {
            const vencimento = texto(t.dataVencimento).slice(0, 10);
            const valor = dinheiro(t.valor);
            return {
                id: texto(t.id), vencimento, valor: dinheiro(t.valorCorrigido) || valor, vencida: Boolean(vencimento) && vencimento < hoje,
                pix: texto(t.codigoPix) || null, linhaDigitavel: texto(t.linhaDigitavel) || null, link: linkSeguro(t.link) || linkSeguro(t.link_cobranca),
            };
        })
        .filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.vencimento))
        .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
}

const partes = (bruto) => {
    let d = String(bruto ?? "").replace(/\D/g, "");
    if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
    if (d.startsWith("0")) d = d.slice(1);
    return { ddd: d.length >= 10 ? d.slice(0, 2) : "", fim: d.length >= 8 ? d.slice(-8) : "" };
};
/** Mesmo telefone: os 8 últimos dígitos iguais e, quando os dois têm DDD, o mesmo DDD (número discado sem DDD também vale). */
export function telefoneDoCliente(numero, telefones) {
    const n = partes(numero);
    return Boolean(n.fim) && telefones.some((t) => { const p = partes(t); return p.fim === n.fim && (!p.ddd || !n.ddd || p.ddd === n.ddd); });
}

const TOQUE_JUNTO_MS = 90_000;
/**
 * A mesma ligação toca em vários ramais e cada um grava a sua linha. Fica uma só: a de quem atendeu ou, se ninguém atendeu, uma perdida sem nome
 * (ninguém em especial deixou de atender). `linhas`: { direcao, resultado, em, quem }, em qualquer ordem.
 */
export function juntarToques(linhas) {
    const ordem = [...linhas].sort((a, b) => a.em.localeCompare(b.em));
    const perdida = (l) => l.direcao === "in" && l.resultado !== "atendida";
    const perto = (a, b) => Math.abs(Date.parse(a.em) - Date.parse(b.em)) <= TOQUE_JUNTO_MS;
    const atendidas = ordem.filter((l) => l.direcao === "in" && l.resultado === "atendida");
    const saida = [];
    let ultima = null;
    for (const l of ordem) {
        if (!perdida(l)) { saida.push(l); continue; }
        if (atendidas.some((a) => perto(a, l))) continue;
        if (ultima && perto(ultima, l)) { ultima.quem = ""; continue; }
        ultima = { ...l };
        saida.push(ultima);
    }
    return saida;
}

const ACOES_WIFI = {
    "ROTEADOR.WIFI_SENHA_PEDIDA": "pediu a troca da senha do Wi-Fi",
    "ROTEADOR.WIFI_NOME_PEDIDO": "pediu a troca do nome do Wi-Fi",
};
const iso = (v) => { const d = new Date(v); return Number.isNaN(+d) ? null : d.toISOString(); };

export function criarServicoFichaExtras({
    db = dbPadrao,
    fetchImpl = (...a) => fetch(...a),
    agora = () => Date.now(),
    consultarContratos = consultarContratosUra,
    trocasDoSite = () => criarServicoTrocasWifi().listar(24 * 7),
    preparar = async () => { await Promise.all([garantirSchemaPhone(), garantirTabelaTelefones(db), ensureAuditLogsTable(db), criarServicoFichaRecados({ db }).garantirTabelas()]); },
    config = () => ({
        baseUrl: String(process.env.SGP_URA_BASE_URL || process.env.SGP_BASE_URL || "").replace(/\/+$/, ""),
        username: process.env.SGP_URA_USERNAME || process.env.SGP_USERNAME || "",
        password: process.env.SGP_URA_PASSWORD || process.env.SGP_PASSWORD || "",
    }),
} = {}) {
    const cacheFaturas = new Map();
    let cacheTrocas = null;
    let tabela = null;
    let preparado = null;
    const garantirAnotacoes = () => {
        tabela ??= db.query(`CREATE TABLE IF NOT EXISTS ficha_anotacoes (
            empresa_id INT NOT NULL,
            contrato VARCHAR(20) NOT NULL,
            texto VARCHAR(${MAX_ANOTACAO}) NOT NULL DEFAULT '',
            autor_id INT NOT NULL,
            versao INT NOT NULL DEFAULT 1,
            atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (empresa_id, contrato)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch((e) => { tabela = null; throw e; });
        return tabela;
    };
    const garantirLeituras = () => { preparado ??= preparar().catch((e) => { preparado = null; throw e; }); return preparado; };

    async function pagina(c, contrato, offset) {
        const res = await fetchImpl(`${c.baseUrl}/api/ura/titulos/`, {
            method: "POST",
            signal: AbortSignal.timeout(15_000),
            headers: {
                Authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString("base64")}`,
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json",
            },
            body: new URLSearchParams({ contrato, offset: String(offset), limit: String(POR_PAGINA) }),
        });
        if (!res.ok) throw new Error(`SGP respondeu ${res.status} ao listar as faturas`);
        const j = await res.json();
        return Array.isArray(j?.titulos) ? j.titulos : [];
    }

    async function telefones(empresaId, contrato) {
        const [doSgp, vinculados] = await Promise.allSettled([
            consultarContratos({ contrato }),
            db.query("SELECT telefone FROM telefone_cliente WHERE empresa_id = ? AND contrato = ?", [empresaId, contrato]),
        ]);
        const cadastro = doSgp.status === "fulfilled" ? (doSgp.value || []).filter((x) => texto(x.contratoId ?? x.contrato ?? x.id) === contrato).flatMap(telefonesDoContrato) : [];
        const aprendidos = vinculados.status === "fulfilled" ? vinculados.value[0].map((r) => r.telefone) : [];
        return { lista: [...new Set([...cadastro, ...aprendidos])].filter((t) => partes(t).fim), completo: doSgp.status === "fulfilled" };
    }

    async function ligacoes(empresaId, contrato) {
        const { lista, completo } = await telefones(empresaId, contrato);
        const finais = [...new Set(lista.map((t) => partes(t).fim))].slice(0, 12);
        if (!finais.length) return { itens: [], completo };
        const [rows] = await db.query(
            `SELECT c.id, c.direcao, c.numero, c.resultado, c.duracao_seg, c.inicio, u.nome FROM phone_calls c LEFT JOIN usuarios u ON u.id = c.usuario_id
             WHERE c.empresa_id = ? AND c.inicio >= NOW() - INTERVAL ${DIAS} DAY AND (${finais.map(() => "c.numero LIKE ?").join(" OR ")})
             ORDER BY c.inicio DESC LIMIT 200`, [empresaId, ...finais.map((f) => `%${f}`)]);
        return {
            completo,
            itens: juntarToques(rows.filter((r) => telefoneDoCliente(r.numero, lista) && iso(r.inicio)).map((r) => ({
                id: `lig-${r.id}`, tipo: "ligacao", em: iso(r.inicio), quem: r.nome || "", direcao: r.direcao === "out" ? "out" : "in",
                resultado: r.resultado, duracaoSeg: Number(r.duracao_seg) || 0,
            }))),
        };
    }

    async function recados(empresaId, contrato) {
        const [rows] = await db.query(
            `SELECT r.id, r.texto, r.criado_em, u.nome AS de, GROUP_CONCAT(p.nome ORDER BY p.nome SEPARATOR ', ') AS para, COUNT(p.id) AS pessoas
             FROM ficha_recados r LEFT JOIN usuarios u ON u.id = r.de_id LEFT JOIN ficha_recados_destinos d ON d.recado_id = r.id LEFT JOIN usuarios p ON p.id = d.usuario_id
             WHERE r.empresa_id = ? AND r.contrato = ? AND r.criado_em >= NOW() - INTERVAL ${DIAS} DAY
             GROUP BY r.id, r.texto, r.criado_em, u.nome ORDER BY r.id DESC LIMIT 30`, [empresaId, contrato]);
        return rows.map((r) => ({
            id: `rec-${r.id}`, tipo: "recado", em: iso(r.criado_em), quem: r.de || "", texto: r.texto,
            para: Number(r.pessoas) > 3 ? `${r.pessoas} pessoas` : r.para || "",
        }));
    }

    async function trocasDaEquipe(empresaId, contrato) {
        const acoes = Object.keys(ACOES_WIFI);
        const [rows] = await db.query(
            `SELECT id, acao, usuario_nome, metadata, created_at FROM audit_logs
             WHERE entidade = 'contrato' AND entidade_id = ? AND empresa_id = ? AND acao IN (${acoes.map(() => "?").join(",")}) AND created_at >= NOW() - INTERVAL ${DIAS} DAY
             ORDER BY id DESC LIMIT 30`, [contrato, empresaId, ...acoes]);
        return rows.map((r) => ({ id: `wifi-${r.id}`, tipo: "wifi", em: iso(r.created_at), quem: r.usuario_nome || "", texto: ACOES_WIFI[r.acao], nome: texto(parseAuditJson(r.metadata)?.nome).slice(0, 40) || undefined }));
    }

    /** Trocas que o próprio cliente fez no site ou no app (o site guarda os últimos 7 dias). As da equipe já vêm da auditoria. */
    async function trocasDoCliente(contrato) {
        if (!cacheTrocas || cacheTrocas.ate <= agora()) {
            const promessa = Promise.resolve().then(trocasDoSite);
            cacheTrocas = { promessa, ate: agora() + TROCAS_CACHE_MS };
            promessa.catch(() => { cacheTrocas = null; });
        }
        return (await cacheTrocas.promessa).filter((t) => t.contrato === contrato && !t.porEquipe && iso(t.quando))
            .map((t) => ({ id: `site-${t.id}`, tipo: "wifi", em: iso(t.quando), quem: "", texto: "O cliente trocou a senha do Wi-Fi pelo site ou app" }));
    }

    return {
        async faturas(contratoBruto) {
            const contrato = contratoValido(contratoBruto);
            const guardado = cacheFaturas.get(contrato);
            if (guardado && guardado.ate > agora()) return guardado.dados;
            const c = config();
            if (!c.baseUrl || !c.username || !c.password) throw erro(400, "A consulta de faturas do SGP não está configurada.");
            const titulos = [];
            for (let i = 0; i < MAX_PAGINAS; i += 1) {
                const lote = await pagina(c, contrato, titulos.length);
                titulos.push(...lote);
                if (lote.length < POR_PAGINA) break;
            }
            const todas = faturasEmAberto(titulos, contrato, hojeEmSaoPaulo(agora()));
            const dados = { total: todas.length, itens: todas.slice(0, MAX_FATURAS) };
            if (cacheFaturas.size > 200) cacheFaturas.clear();
            cacheFaturas.set(contrato, { dados, ate: agora() + FATURAS_CACHE_MS });
            return dados;
        },

        /** Contato da equipe com o cliente, do mais novo para o mais antigo. Uma fonte fora do ar não esconde as outras: vai em `faltou`. */
        async linhaDoTempo(empresaId, contratoBruto) {
            const contrato = contratoValido(contratoBruto);
            await garantirLeituras();
            const nomes = ["ligações", "recados", "trocas de Wi-Fi da equipe", "trocas de Wi-Fi do cliente"];
            const r = await Promise.allSettled([ligacoes(empresaId, contrato), recados(empresaId, contrato), trocasDaEquipe(empresaId, contrato), trocasDoCliente(contrato)]);
            const faltou = nomes.filter((_, i) => r[i].status === "rejected");
            if (r[0].status === "fulfilled" && !r[0].value.completo) faltou.unshift(nomes[0]);
            const itens = r.flatMap((x) => (x.status === "fulfilled" ? x.value.itens ?? x.value : [])).filter((x) => x.em);
            itens.sort((a, b) => b.em.localeCompare(a.em));
            return { dias: DIAS, itens: itens.slice(0, MAX_EVENTOS), faltou };
        },

        async anotacao(empresaId, contratoBruto) {
            const contrato = contratoValido(contratoBruto);
            await garantirAnotacoes();
            const [rows] = await db.query(
                "SELECT a.texto, a.versao, a.atualizado_em, u.nome FROM ficha_anotacoes a LEFT JOIN usuarios u ON u.id = a.autor_id WHERE a.empresa_id = ? AND a.contrato = ?", [empresaId, contrato]);
            const a = rows[0];
            return { texto: a?.texto || "", versao: Number(a?.versao) || 0, autor: a?.nome || "", em: a ? iso(a.atualizado_em) : null };
        },

        /** Grava só se ninguém mudou desde que a pessoa abriu (`versao`): uma anotação não apaga a do colega. Texto vazio tira o lembrete. */
        async anotar(usuario, contratoBruto, dados) {
            const contrato = contratoValido(contratoBruto);
            const novo = String(dados?.texto ?? "").replace(/\s+/g, " ").trim();
            const versao = Number(dados?.versao ?? 0);
            if (novo.length > MAX_ANOTACAO) throw erro(400, `Use até ${MAX_ANOTACAO} letras.`);
            if (!Number.isInteger(versao) || versao < 0) throw erro(400, "Anotação inválida.");
            await garantirAnotacoes();
            const [r] = versao === 0
                ? await db.query("INSERT IGNORE INTO ficha_anotacoes (empresa_id, contrato, texto, autor_id) VALUES (?, ?, ?, ?)", [usuario.empresa_id, contrato, novo, usuario.id])
                : await db.query("UPDATE ficha_anotacoes SET texto = ?, autor_id = ?, versao = versao + 1, atualizado_em = NOW() WHERE empresa_id = ? AND contrato = ? AND versao = ?", [novo, usuario.id, usuario.empresa_id, contrato, versao]);
            if (!r.affectedRows) throw erro(409, "Outra pessoa mudou esta anotação agora há pouco. Veja o texto novo antes de salvar.");
            return this.anotacao(usuario.empresa_id, contrato);
        },
    };
}
