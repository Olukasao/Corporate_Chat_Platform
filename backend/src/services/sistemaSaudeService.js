// Painel de saúde do sistema: servidor (VM), cópias de segurança, temperatura e serviços, só leitura.
// Também manda ao site, a cada minuto, um "estou vivo" com os problemas atuais: é o site (fora do escritório)
// que avisa no celular quando a VM cai, porque daqui de dentro não dá para avisar da própria queda.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { situacaoZabbix } from "./zabbixService.js";

const executar = promisify(execFile);
const MIN = 60_000, HORA = 60 * MIN, DIA = 24 * HORA;
const DIAS_PARADAS = 30;
const VALIDADE_MS = 15_000;
const CONFIRMACOES = 3; // minutos seguidos com o problema antes de ele ir para o celular

/** Parar um destes nunca é "de propósito": sem ele a equipe ou o cliente fica na mão. */
const ESSENCIAIS = new Set(["chat-interno", "agenda-tecnicos", "dashboard", "AcessaNetApp", "acessanet-chat-api", "acessanet-wifi-radius", "acessanet-router-agent", "rustdesk-hbbs", "rustdesk-hbbr"]);
/** Aparecem no painel, mas não tocam o celular de ninguém. */
const deTeste = (nome) => /teste|test$|-lab|premiaclub|site-acessanet/.test(nome);

const pior = (estados) => (estados.includes("falha") ? "falha" : estados.includes("lento") ? "lento" : "ok");
const faixa = (valor, atencao, critico) => (valor >= critico ? "falha" : valor >= atencao ? "lento" : "ok");
const pct = (parte, total) => (total > 0 ? Math.round((parte / total) * 100) : 0);

/** /proc/meminfo -> bytes. "Disponível" já desconta o cache que o Linux devolve sozinho. Puro. */
export const lerMemoria = (texto) => {
    const kb = (nome) => Number(new RegExp(`^${nome}:\\s+(\\d+)`, "m").exec(texto)?.[1] || 0) * 1024;
    return { total: kb("MemTotal"), usada: kb("MemTotal") - kb("MemAvailable"), swapTotal: kb("SwapTotal"), swapUsada: kb("SwapTotal") - kb("SwapFree") };
};

/**
 * Paradas da máquina a partir das ligadas registradas no journal: o vão entre a última linha de uma e a primeira da seguinte.
 * Sem um desligamento registrado perto do fim, foi queda (energia, temperatura, servidor físico). Puro.
 */
export const paradasDaMaquina = (ligadas, desligamentos, agora = Date.now(), dias = DIAS_PARADAS) => {
    const l = [...ligadas].sort((a, b) => a.inicio - b.inicio);
    return l.slice(1)
        .map((b, i) => ({ caiu: l[i].fim, voltou: b.inicio, planejada: desligamentos.some((d) => Math.abs(d - l[i].fim) < 3 * MIN) }))
        .filter((p) => agora - p.voltou < dias * DIA)
        .map((p) => ({ caiuEm: new Date(p.caiu).toISOString(), voltouEm: new Date(p.voltou).toISOString(), duracaoMs: p.voltou - p.caiu, planejada: p.planejada }))
        .reverse();
};

/** Só nome, estado e números: o jlist traz as variáveis de ambiente (senhas) de cada serviço e nada disso pode sair daqui. Puro. */
export const servicosPm2 = (jlist, agora = Date.now()) => jlist
    .map((p) => {
        const status = String(p?.pm2_env?.status || "desconhecido"), nome = String(p?.name || "?");
        const noAr = status === "online", parado = status === "stopped" && !ESSENCIAIS.has(nome);
        return {
            nome, teste: deTeste(nome),
            estado: noAr ? "ok" : parado ? "parado" : "falha",
            desde: noAr && p.pm2_env.pm_uptime ? new Date(p.pm2_env.pm_uptime).toISOString() : null,
            noArMs: noAr && p.pm2_env.pm_uptime ? agora - p.pm2_env.pm_uptime : null,
            memoria: Number(p?.monit?.memory) || 0,
        };
    })
    .sort((a, b) => (a.estado === "falha" ? 0 : 1) - (b.estado === "falha" ? 0 : 1) || (a.estado === "parado") - (b.estado === "parado") || Number(a.teste) - Number(b.teste) || a.nome.localeCompare(b.nome));

const PASTA = "/home/noc/backups";
const COPIAS = [
    { id: "chat", nome: "Banco do chat e do Workspace", atrasoH: 26, falhaH: 50, onde: [[`${PASTA}/diario`, /^chat_interno-.*\.sql\.gz$/], [PASTA, /^chat_interno.*\.sql\.gz$/]] },
    { id: "agenda", nome: "Agenda de técnicos", atrasoH: 26, falhaH: 50, onde: [[`${PASTA}/diario`, /^agenda-.*\.tar\.gz$/]] },
    { id: "site", nome: "Banco do site", atrasoH: 7 * 24, falhaH: 30 * 24, onde: [["/home/noc/acessanet-lab-seg/backups/mysql", /^mysql-.*\.sql\.gz$/]] },
];

/** Cópia mais nova de cada coisa. `listar(pasta)` devolve [{ nome, bytes, em }]. Puro com o `listar` injetado. */
export const situacaoCopias = (listar, agora = Date.now(), copias = COPIAS) => copias.map(({ id, nome, atrasoH, falhaH, onde }) => {
    const achados = onde.flatMap(([pasta, padrao]) => listar(pasta).filter((a) => padrao.test(a.nome) && a.bytes > 0));
    const ultima = achados.reduce((m, a) => (!m || a.em > m.em ? a : m), null);
    const h = ultima ? (agora - ultima.em) / HORA : Infinity;
    return { id, nome, estado: faixa(h, atrasoH, falhaH), em: ultima ? new Date(ultima.em).toISOString() : null, bytes: ultima?.bytes ?? 0, guardadas: achados.length };
});

const listarPasta = (pasta) => {
    try {
        return fs.readdirSync(pasta).map((nome) => { const s = fs.statSync(path.join(pasta, nome)); return { nome, bytes: s.isFile() ? s.size : 0, em: s.mtimeMs }; });
    } catch { return []; }
};

/** O que merece tocar o celular. Texto curto, sem dado de cliente. Puro. */
export const problemasAtuais = ({ servidor, servicos, copias, temperatura }) => [
    ...(servidor?.disco?.estado === "falha" ? [{ id: "disco", texto: `Disco com ${servidor.disco.uso}% usado` }] : []),
    ...(servidor?.memoria?.estado === "falha" ? [{ id: "memoria", texto: `Memória com ${servidor.memoria.uso}% usada` }] : []),
    ...(servicos ?? []).filter((s) => s.estado === "falha" && !s.teste).map((s) => ({ id: `servico:${s.nome}`.replace(/[^\w:.-]/g, "_").slice(0, 80), texto: `Serviço ${s.nome} fora do ar` })),
    ...(copias ?? []).filter((c) => c.estado === "falha").map((c) => ({ id: `copia:${c.id}`, texto: `${c.nome}: ${c.em ? "cópia de segurança atrasada" : "sem cópia de segurança"}` })),
    ...(temperatura?.pops ?? []).filter((p) => p.nivel).map((p) => ({ id: `temp:${p.pop}`.replace(/[^\w:.-]/g, "_").slice(0, 80), texto: `${p.pop} com ${p.temperatura} °C (normal ${p.normal} °C)` })),
].slice(0, 20);

/** Só passa o que ficou `minimo` leituras seguidas: reinício rápido de serviço não vira aviso. Devolve a contagem nova. Puro. */
export const confirmar = (contagem, problemas, minimo = CONFIRMACOES) => {
    const nova = Object.fromEntries(problemas.map((p) => [p.id, (contagem[p.id] || 0) + 1]));
    return { contagem: nova, confirmados: problemas.filter((p) => nova[p.id] >= minimo) };
};

export function criarSistemaSaude({ rodar = async (cmd, args) => (await executar(cmd, args, { timeout: 15_000, maxBuffer: 32 * 1048576, env: { ...process.env, LC_ALL: "C" } })).stdout, listar = listarPasta, zabbix = situacaoZabbix, agora = () => Date.now(), sistema = os, arquivos = fs } = {}) {
    let guardado = null, emCurso = null, cpuAntes = null;

    const usoCpu = () => {
        const t = sistema.cpus().reduce((s, c) => { const total = Object.values(c.times).reduce((a, b) => a + b, 0); return { total: s.total + total, livre: s.livre + c.times.idle }; }, { total: 0, livre: 0 });
        const antes = cpuAntes;
        cpuAntes = t;
        // Primeira leitura: sem intervalo para comparar, usa a carga média do último minuto.
        if (!antes || t.total <= antes.total) return Math.min(100, Math.round((sistema.loadavg()[0] / sistema.cpus().length) * 100));
        return Math.round(100 - ((t.livre - antes.livre) / (t.total - antes.total)) * 100);
    };

    const lerServidor = async () => {
        const mem = lerMemoria(arquivos.readFileSync("/proc/meminfo", "utf8"));
        const d = arquivos.statfsSync("/");
        // Igual ao df: o espaço reservado do root não conta como livre.
        const usado = (d.blocks - d.bfree) * d.bsize, livre = d.bavail * d.bsize;
        const cpu = usoCpu(), uDisco = pct(usado, usado + livre), uMem = pct(mem.usada, mem.total);
        return {
            nome: sistema.hostname(), ligadoDesde: new Date(agora() - sistema.uptime() * 1000).toISOString(),
            processador: { uso: cpu, nucleos: sistema.cpus().length, estado: faixa(cpu, 85, 101) },
            memoria: { uso: uMem, usada: mem.usada, total: mem.total, estado: faixa(uMem, 85, 93) },
            disco: { uso: uDisco, usado, livre, estado: faixa(uDisco, 80, 90) },
        };
    };
    const lerParadas = async () => {
        const [boots, last] = await Promise.all([rodar("journalctl", ["--list-boots", "--no-pager", "-o", "json"]), rodar("last", ["-x", "-F", "shutdown"])]);
        const ligadas = JSON.parse(boots).map((b) => ({ inicio: b.first_entry / 1000, fim: b.last_entry / 1000 }));
        const desligamentos = last.split("\n").map((l) => /^shutdown.*?\w{3} (\w{3}\s+\d+ [\d:]{8} \d{4}) - /.exec(l)?.[1]).filter(Boolean).map((t) => Date.parse(t));
        return paradasDaMaquina(ligadas, desligamentos, agora());
    };
    const lerServicos = async () => {
        const saida = await rodar("pm2", ["jlist"]);
        return servicosPm2(JSON.parse(saida.slice(saida.search(/\[(\{|\])/))), agora());
    };
    const lerBase = async () => Promise.all([["mariadb", "Banco de dados (MariaDB)"], ["nginx", "Entrada web (nginx)"]].map(async ([unidade, nome]) => {
        const s = await rodar("systemctl", ["is-active", unidade]).catch((e) => e?.stdout || "");
        return { nome, teste: false, estado: String(s).trim() === "active" ? "ok" : "falha", desde: null, noArMs: null, memoria: 0 };
    }));

    const coletar = async () => {
        const avisos = [];
        // Uma leitura que falha vira aviso no painel e não derruba as outras.
        const tentar = async (nome, fn, vazio) => { try { return await fn(); } catch (e) { avisos.push(nome); console.warn(`[saude] ${nome}:`, e?.code || e?.name); return vazio; } };
        const [servidor, paradas, pm2, base] = await Promise.all([
            tentar("servidor", lerServidor, null), tentar("paradas", lerParadas, null), tentar("serviços", lerServicos, []), tentar("serviços do sistema", lerBase, []),
        ]);
        const copias = situacaoCopias(listar, agora());
        const servicos = [...base, ...pm2];
        const temperatura = zabbix(agora());
        const dados = { servidor, paradas, copias, servicos, temperatura: { configurado: temperatura.configurado, atualizadoEm: temperatura.atualizadoEm, pops: temperatura.pops } };
        const geral = pior([
            ...(servidor ? [servidor.processador.estado, servidor.memoria.estado, servidor.disco.estado] : ["lento"]),
            ...copias.map((c) => c.estado), ...servicos.map((s) => (s.estado === "falha" ? (s.teste ? "lento" : "falha") : "ok")),
            ...temperatura.pops.map((p) => (p.nivel === "critico" ? "falha" : p.nivel ? "lento" : "ok")), ...(avisos.length ? ["lento"] : []),
        ]);
        return { verificadoEm: new Date(agora()).toISOString(), geral, ...dados, semLeitura: avisos };
    };

    return {
        async verificar() {
            if (guardado && agora() - guardado.em < VALIDADE_MS) return guardado.dados;
            emCurso ??= coletar().then((dados) => { guardado = { em: agora(), dados }; return dados; }).finally(() => { emCurso = null; });
            return emCurso;
        },
    };
}

export const configVigia = (env = process.env) => {
    let url = String(env.VIGIA_URL || "").trim();
    if (!url) try { url = `${new URL(String(env.CONTRATACOES_FEED_URL || "")).origin}/api/integracoes/vigia/sinal`; } catch { url = ""; }
    return { url, token: String(env.MARKETING_FEED_TOKEN || "").trim() };
};

/** O "estou vivo" para o site. `situacao()` diz ao painel se o aviso no celular está funcionando. */
export function criarVigiaCelular({ saude, env = process.env, buscar = globalThis.fetch, agora = () => Date.now(), ligado = true } = {}) {
    let contagem = {}, estado = { celular: null, em: null }, timer = null, avisouErroEm = 0;
    const postar = async (corpo) => {
        const { url, token } = configVigia(env);
        if (!url || !token) throw new Error("vigia sem endereço ou token");
        const r = await buscar(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(20_000), redirect: "error" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
    };
    const ciclo = async () => {
        // O sinal sai mesmo se a coleta falhar: coleta ruim não pode parecer servidor caído.
        let confirmados = [];
        try { ({ contagem, confirmados } = confirmar(contagem, problemasAtuais(await saude.verificar()))); } catch (e) { console.warn("[saude] coleta:", e?.message); }
        try {
            const r = await postar({ problemas: confirmados });
            estado = { celular: r.celular === true, em: agora() };
        } catch (e) {
            if (agora() - avisouErroEm > HORA) { avisouErroEm = agora(); console.warn("[saude] sinal ao site:", e?.message); }
        }
    };
    return {
        ciclo,
        iniciar() {
            if (!ligado || timer) return;
            timer = setInterval(() => void ciclo(), MIN);
            timer.unref?.();
            setTimeout(() => void ciclo(), 10_000).unref?.();
        },
        /** "ligado" | "sem-telegram" (o site recebe, mas não tem para onde avisar) | "sem-sinal" | "teste" */
        situacao: () => ({ estado: !ligado ? "teste" : !estado.em || agora() - estado.em > 5 * MIN ? "sem-sinal" : estado.celular ? "ligado" : "sem-telegram", ultimoSinal: estado.em ? new Date(estado.em).toISOString() : null }),
        async testar() {
            if (!ligado) return { enviado: false, motivo: "O ambiente de testes não manda aviso ao celular." };
            const r = await postar({ problemas: [], teste: true });
            return r.enviado ? { enviado: true } : { enviado: false, motivo: r.celular ? "O Telegram não aceitou a mensagem." : "O Telegram ainda não foi configurado no site." };
        },
    };
}

export const sistemaSaude = criarSistemaSaude();
export const vigiaCelular = criarVigiaCelular({ saude: sistemaSaude, ligado: process.env.AMBIENTE_TESTE !== "1" });
