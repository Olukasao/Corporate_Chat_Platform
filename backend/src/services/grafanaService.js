// Aba Monitoramento: mostra o Grafana dentro do Workspace. O servidor fica no meio, com o token de leitura (~/.grafana-token),
// que nunca vai para o computador da pessoa. Só passam páginas, arquivos e consultas; nada que altere o Grafana ou o Zabbix.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

export const URL_GRAFANA = (process.env.ZABBIX_GRAFANA_URL || "http://192.168.1.160:3000").replace(/\/+$/, "");
const ARQUIVO_TOKEN = process.env.ZABBIX_GRAFANA_TOKEN_FILE || path.join(os.homedir(), ".grafana-token");
export const lerTokenGrafana = () => { try { return fs.readFileSync(ARQUIVO_TOKEN, "utf8").trim(); } catch { return ""; } };

// ---- passe de acesso (vai na URL do quadro, porque a página não consegue mandar o login do chat) ----
const JANELA_MS = 12 * 3600_000;
const assinar = (dados, segredo) => crypto.createHmac("sha256", `monitoramento:${segredo}`).update(dados).digest("base64url");
/** Vale de 12 a 24 h e não serve para nada além desta aba. O mesmo passe se repete dentro da janela, para aproveitar o cache. */
export const criarPasse = (usuarioId, segredo, agora = Date.now()) => {
    const dados = `${Number(usuarioId)}-${(Math.floor(agora / JANELA_MS) + 2) * JANELA_MS}`;
    return `${dados}-${assinar(dados, segredo)}`;
};
export const lerPasse = (passe, segredo, agora = Date.now()) => {
    const m = /^(\d+)-(\d+)-([\w-]{43})$/.exec(String(passe));
    if (!m) return null;
    const certa = Buffer.from(assinar(`${m[1]}-${m[2]}`, segredo)), veio = Buffer.from(m[3]);
    return certa.length === veio.length && crypto.timingSafeEqual(certa, veio) && Number(m[2]) > agora ? Number(m[1]) : null;
};

/** O que pode passar para o Grafana. Puro. `caminho` sem a query. */
export const permitido = (metodo, caminho, corpo) => {
    if (/%2f|%5c|%2e|\\|\/\.\.?(\/|$)/i.test(caminho)) return false;
    if (metodo === "GET" || metodo === "HEAD") return /^\/$|^\/(d|d-solo|dashboards|public|avatar)(\/|$)|^\/api\/(?!datasources\/proxy|admin|serviceaccounts|user\/auth-tokens|live)/.test(caminho) || /^\/(apis|bootdata)(\/|$)/.test(caminho);
    if (metodo !== "POST") return false;
    if (caminho === "/api/ds/query" || /^\/apis\/features\.grafana\.app\/v\w+\/namespaces\/[\w-]+\/ofrep\/v1\/evaluate\/flags$/.test(caminho)) return true;
    if (/^\/api\/datasources\/(uid\/)?[\w-]+\/resources\/zabbix-api$/.test(caminho)) {
        try { return /^([a-z]+\.get|apiinfo\.version)$/i.test(JSON.parse(corpo.toString("utf8")).method); } catch { return false; }
    }
    return false;
};

/** Faz a página do Grafana funcionar dentro de `base` (ex.: /monitoramento/<passe>). Puro. */
export const ajustarPagina = (html, base) => html
    .replace(/<base href="\/"\s*\/?>/, `<base href="${base}/" />`)
    .replaceAll('"appSubUrl":""', `"appSubUrl":"${base}"`)
    .replaceAll('"liveEnabled":true', '"liveEnabled":false');

/** Imagens e links escritos à mão nos painéis apontam para a raiz do Grafana. Puro. */
export const ajustarPainel = (json, base) => json
    .replace(/((?:src|href)=\\?["']|url\(\\?["']?)\/(public|d|dashboards)\//g, `$1${base}/$2/`);

const NAO_REPASSAR = new Set(["connection", "content-encoding", "content-length", "transfer-encoding", "keep-alive", "set-cookie", "x-frame-options", "content-security-policy", "server"]);
/** Repassa um pedido já autorizado. `caminho` começa com "/" e inclui a query. */
export async function repassar(req, res, { caminho, base, corpo }) {
    const headers = { Authorization: `Bearer ${lerTokenGrafana()}` };
    for (const h of ["accept", "accept-language", "content-type", "if-none-match", "if-modified-since", "x-datasource-uid", "x-plugin-id", "x-panel-id", "x-dashboard-uid", "x-query-group-id", "x-panel-plugin-id", "x-grafana-org-id"]) {
        if (req.headers[h]) headers[h] = req.headers[h];
    }
    const controle = new AbortController();
    const limite = setTimeout(() => controle.abort(), 90_000);
    res.on("close", () => { clearTimeout(limite); if (!res.writableEnded) controle.abort(); });
    const r = await fetch(URL_GRAFANA + caminho, { method: req.method, headers, body: req.method === "POST" ? corpo : undefined, redirect: "manual", signal: controle.signal });
    res.status(r.status);
    r.headers.forEach((v, k) => { if (!NAO_REPASSAR.has(k)) res.setHeader(k, v); });
    const destino = r.headers.get("location");
    if (destino) res.setHeader("location", destino.startsWith("/") ? base + destino : `${base}/`);
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (/^text\/html/.test(r.headers.get("content-type") || "")) {
        res.setHeader("Content-Security-Policy", "object-src 'none'; base-uri 'self'; connect-src 'self'; form-action 'none'");
        return res.end(ajustarPagina(await r.text(), base));
    }
    if (r.ok && /^\/(api\/dashboards\/uid|apis\/dashboard\.grafana\.app)\//.test(caminho)) return res.end(ajustarPainel(await r.text(), base));
    // Os arquivos do Grafana têm o nome mudado a cada versão: podem ficar guardados.
    if (r.ok && caminho.startsWith("/public/build/")) res.setHeader("Cache-Control", "private, max-age=43200, immutable");
    if (!r.body) return res.end();
    return Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
}

/** Painéis do Grafana por pasta; os antigos e em teste (pastas com ponto na frente) vão para o fim. Puro. */
export const organizarPaineis = (itens) => {
    const pastas = new Map();
    for (const i of itens) {
        if (i?.type !== "dash-db") continue;
        const pasta = String(i.folderTitle || "Geral");
        const titulo = String(i.title || "").replace(/^\s*acessa\s?net\s*-\s*/i, "").trim() || "Sem nome";
        (pastas.get(pasta) ?? pastas.set(pasta, []).get(pasta)).push({ uid: i.uid, titulo });
    }
    const antiga = (p) => p.startsWith(".");
    const ordem = (p) => (/^geral$/i.test(p) ? 0 : antiga(p) ? 2 : 1);
    return [...pastas]
        .sort(([a], [b]) => ordem(a) - ordem(b) || a.localeCompare(b, "pt-BR"))
        .map(([pasta, paineis]) => ({ pasta: { ".dev": "Em teste", ".deprecated": "Antigos" }[pasta] || pasta, antiga: antiga(pasta), paineis: paineis.sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR", { numeric: true })) }));
};
let cache = { ate: 0, grupos: null };
export async function listarPaineis() {
    if (cache.grupos && Date.now() < cache.ate) return cache.grupos;
    const r = await fetch(`${URL_GRAFANA}/api/search?type=dash-db&limit=500`, { headers: { Authorization: `Bearer ${lerTokenGrafana()}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Grafana respondeu ${r.status}`);
    cache = { ate: Date.now() + 60_000, grupos: organizarPaineis(await r.json()) };
    return cache.grupos;
}
