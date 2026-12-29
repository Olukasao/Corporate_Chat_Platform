// Temperatura dos POPs e PONs com problema, lidas do Zabbix pelo Grafana (SOMENTE LEITURA: só métodos ".get").
// Token de leitura em ~/.grafana-token (ou ZABBIX_GRAFANA_TOKEN_FILE). Sem o arquivo, tudo fica desligado sem erro.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const URL_GRAFANA = (process.env.ZABBIX_GRAFANA_URL || "http://192.168.1.160:3000").replace(/\/+$/, "");
const FONTE = process.env.ZABBIX_GRAFANA_DATASOURCE || "deh79grg9p24gf";
const FONTE_ID = Number(process.env.ZABBIX_GRAFANA_DATASOURCE_ID || 1);
const ARQUIVO_TOKEN = process.env.ZABBIX_GRAFANA_TOKEN_FILE || path.join(os.homedir(), ".grafana-token");
const ARQUIVO_ESTADO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../cache/zabbix-temperatura.json");
const MIN = 60_000, HORA = 60 * MIN, DIA = 24 * HORA;

/** Equipamento no Zabbix -> POP. `olt` = nome da mesma OLT na OLT Cloud (conferido em 29/12/2026 pelo número de ONTs de cada PON). */
export const EQUIPAMENTOS = {
    OLT_Huawei_PV_02: { pop: "PV", olt: "GPON-OLT-PV-001" },
    OLT_Huawei_POP_DAS: { pop: "DAS", olt: "GPON-OLT-DAS-001" },
    OLT_Huawei_POP_FMO: { pop: "FMO", olt: "GPON-OLT-MRT-001" },
    OLT_Huawei_POP_LRJ: { pop: "LRJ", olt: "GPON-OLT-LRJ-001" },
    OLT_Huawei_POP_SERPA: { pop: "SERPA", olt: "GPON-OLT-SRP-001" },
    SW_CORE_10G_DAS: { pop: "DAS" }, SW_CORE_40G_DAS: { pop: "DAS" },
    SW_CORE_40G_FMO: { pop: "FMO" },
    SW_CORE_40G_LRJ: { pop: "LRJ" }, SW_CORE_40G_LRJ_002: { pop: "LRJ" },
    SW_CORE_40G_ASCT: { pop: "ASCT" },
    "HILLSTONE SG-6000": { pop: "Firewall Hillstone" },
};
export const REGRAS = {
    alerta: 10, // graus acima do normal daquele POP (30 dias até 29/12: só o DAS passou de 9)
    critico: 15,
    fim: 6, // folga para não abrir e fechar o tempo todo
    sustentadoMs: 10 * MIN,
    leituraVelhaMs: 30 * MIN,
    diasBase: 14,
    minimoBase: 12, // leituras no mesmo horário para saber o que é normal
};

const mediana = (v) => { const o = [...v].sort((a, b) => a - b), m = o.length >> 1; return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2; };
/** Cartões da OLT, placa principal dos switches e ar/CPU do firewall. Módulo SFP e porta PON ficam fora: esquentam com o uso, não com a sala. */
export const sensorDeAmbiente = (nome) => /^\[ (SLOT \d+ -|MPU)|"Chassis_Inlet"|Sensor "CPU"/.test(String(nome));

/** Média por hora dos últimos dias -> o normal de cada sensor em cada hora do dia (0 a 23, vizinhas inclusas). Puro. */
export const montarBase = (tendencias, agora = Date.now(), regras = REGRAS) => {
    const porSensor = new Map();
    for (const t of tendencias) {
        const ms = Number(t.clock) * 1000, v = Number(t.value_avg);
        if (!Number.isFinite(v) || v <= 5 || agora - ms > regras.diasBase * DIA) continue;
        const h = Math.floor(ms / HORA) % 24;
        const horas = porSensor.get(t.itemid) ?? porSensor.set(t.itemid, Array.from({ length: 24 }, () => [])).get(t.itemid);
        for (const d of [23, 0, 1]) horas[(h + d) % 24].push(v);
    }
    return new Map([...porSensor].map(([id, horas]) => [id, horas.map((l) => (l.length >= regras.minimoBase ? mediana(l) : null))]));
};

/** Situação de cada POP agora: mediana de quanto cada sensor passa do normal (um sensor isolado não dispara). Puro. */
export const situacaoDosPops = (sensores, base, agora = Date.now(), regras = REGRAS) => {
    const h = Math.floor(agora / HORA) % 24, grupos = new Map();
    for (const s of sensores) {
        const normal = base.get(s.itemid)?.[h], valor = Number(s.lastvalue);
        if (normal == null || !(valor > 5) || agora - Number(s.lastclock) * 1000 > regras.leituraVelhaMs) continue;
        (grupos.get(s.pop) ?? grupos.set(s.pop, []).get(s.pop)).push({ valor, normal });
    }
    return [...grupos].map(([pop, l]) => {
        const quente = l.reduce((a, b) => (b.valor > a.valor ? b : a));
        return { pop, sensores: l.length, acima: Math.round(mediana(l.map((x) => x.valor - x.normal)) * 10) / 10, temperatura: Math.round(quente.valor), normal: Math.round(quente.normal) };
    }).sort((a, b) => b.acima - a.acima);
};

/** Um ciclo do alerta. `estado`: { [pop]: { desde, avisadoEm, nivel, pico } }. Puro: devolve o novo estado e o que avisar. */
export const avaliarAlertas = (pops, estado = {}, agora = Date.now(), regras = REGRAS) => {
    const novo = {}, surgiu = [], normalizou = [];
    const vistos = new Set(pops.map((p) => p.pop));
    // Sem leitura não quer dizer que esfriou: o alerta continua como estava.
    for (const [pop, e] of Object.entries(estado)) if (!vistos.has(pop)) novo[pop] = e;
    for (const p of pops) {
        const antes = estado[p.pop];
        if (p.acima < (antes?.avisadoEm ? regras.fim : regras.alerta)) {
            if (antes?.avisadoEm) normalizou.push({ ...p, desde: new Date(antes.desde).toISOString(), pico: antes.pico, duracaoMs: agora - antes.desde });
            continue;
        }
        const e = { desde: antes?.desde ?? agora, avisadoEm: antes?.avisadoEm ?? null, nivel: antes?.nivel ?? null, pico: Math.max(antes?.pico ?? 0, p.temperatura) };
        const nivel = p.acima >= regras.critico ? "critico" : "alerta";
        if (agora - e.desde >= regras.sustentadoMs && (!e.avisadoEm || (nivel === "critico" && e.nivel !== "critico"))) {
            e.avisadoEm = agora;
            e.nivel = nivel;
            surgiu.push({ ...p, nivel, desde: new Date(e.desde).toISOString() });
        }
        novo[p.pop] = e;
    }
    return { estado: novo, surgiu, normalizou };
};

/** Gatilhos ativos do Zabbix -> PONs com problema, com o nome da OLT Cloud. Puro. */
export const ponsComProblema = (gatilhos) => {
    const mapa = new Map();
    for (const g of gatilhos) {
        if (String(g.value) !== "1") continue; // só problema ativo agora
        const equipamento = g.hosts?.[0]?.name, { olt, pop } = EQUIPAMENTOS[equipamento] ?? {}, texto = String(g.description ?? "");
        const m = /\b0\/(\d+)\/(\d+)\b/.exec(texto);
        const tipo = /Porta PON .* Down/i.test(texto) ? "fora" : /GPON .*Taxa de Erros/i.test(texto) ? "erros" : "";
        if (!olt || !m || !tipo) continue;
        const chave = `${olt}|${m[1]}|${m[2]}`;
        if (mapa.get(chave)?.tipo === "fora") continue;
        mapa.set(chave, { equipamento, pop, olt, slot: m[1], pon: m[2], tipo, desde: new Date(Number(g.lastchange) * 1000).toISOString() });
    }
    return [...mapa.values()];
};

/** Quantos clientes estavam online na hora que antecedeu a queda (null = sem leitura no período). Puro. */
export const clientesAntesDaQueda = (leituras, desde) => {
    const fim = Date.parse(desde);
    const v = leituras.filter((l) => { const t = Number(l.clock) * 1000; return t < fim && fim - t <= HORA; }).map((l) => Number(l.value)).filter(Number.isFinite);
    return v.length ? Math.max(...v) : null;
};
/** PONs fora que valem aviso: queda recente e com clientes (porta vazia ou parada há dias não avisa). Puro. */
export const ponsParaAvisar = (pons, agora = Date.now(), minimo = 2) => pons
    .filter((p) => p.tipo === "fora" && agora - Date.parse(p.desde) <= 7 * DIA && (p.clientes == null || p.clientes >= minimo))
    .map(({ pop, olt, slot, pon, desde, clientes }) => ({ pop, olt, slot, pon, desde, clientes: clientes ?? null }))
    .sort((a, b) => (b.clientes ?? 0) - (a.clientes ?? 0) || a.olt.localeCompare(b.olt) || a.slot - b.slot || a.pon - b.pon);

const lerToken = () => { try { return fs.readFileSync(ARQUIVO_TOKEN, "utf8").trim(); } catch { return ""; } };
export const zabbixConfigurado = () => lerToken() !== "";

export async function consultar(metodo, params) {
    if (!/^[a-z]+\.get$/.test(metodo)) throw new Error("Só consultas são permitidas no Zabbix.");
    const r = await fetch(`${URL_GRAFANA}/api/datasources/uid/${FONTE}/resources/zabbix-api`, {
        method: "POST", signal: AbortSignal.timeout(30_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${lerToken()}` },
        body: JSON.stringify({ datasourceId: FONTE_ID, method: metodo, params }),
    });
    if (!r.ok) throw new Error(`Grafana respondeu ${r.status}`);
    const { result } = await r.json();
    if (!Array.isArray(result)) throw new Error("O Zabbix não devolveu os dados.");
    return result;
}

let sensores = [], base = new Map(), baseEm = 0;
async function renovarBase() {
    const hosts = await consultar("host.get", { output: ["name"], filter: { name: Object.keys(EQUIPAMENTOS) } });
    const itens = await consultar("item.get", { output: ["name", "hostid"], hostids: hosts.map((h) => h.hostid), search: { name: "emperat" }, filter: { status: 0 } });
    const popDe = new Map(hosts.map((h) => [h.hostid, EQUIPAMENTOS[h.name].pop]));
    const achados = itens.filter((i) => sensorDeAmbiente(i.name)).map((i) => ({ itemid: i.itemid, pop: popDe.get(i.hostid) }));
    const tendencias = [];
    for (let i = 0; i < achados.length; i += 20) {
        tendencias.push(...await consultar("trend.get", { output: ["itemid", "clock", "value_avg"], itemids: achados.slice(i, i + 20).map((s) => s.itemid), time_from: Math.floor((Date.now() - REGRAS.diasBase * DIA) / 1000), limit: 20_000 }));
    }
    sensores = achados;
    base = montarBase(tendencias);
    baseEm = Date.now();
}

const clientesPorQueda = new Map(); // "olt|slot|pon|desde" -> clientes online antes de cair
async function contarClientes(pons) {
    const chaveDe = (p) => `${p.olt}|${p.slot}|${p.pon}|${p.desde}`;
    const recentes = pons.filter((p) => p.tipo === "fora" && Date.now() - Date.parse(p.desde) <= 7 * DIA);
    for (const k of clientesPorQueda.keys()) if (!recentes.some((p) => chaveDe(p) === k)) clientesPorQueda.delete(k);
    for (const p of recentes) {
        if (clientesPorQueda.has(chaveDe(p))) continue;
        const [item] = await consultar("item.get", { output: ["value_type"], filter: { name: `[ GPON 0/${p.slot}/${p.pon} ] ONTs On-Line` }, host: p.equipamento });
        const fim = Math.floor(Date.parse(p.desde) / 1000);
        const leituras = item ? await consultar("history.get", { output: ["clock", "value"], itemids: item.itemid, history: Number(item.value_type), time_from: fim - 3600, time_till: fim }) : [];
        clientesPorQueda.set(chaveDe(p), clientesAntesDaQueda(leituras, p.desde));
    }
    return pons.map((p) => (clientesPorQueda.has(chaveDe(p)) ? { ...p, clientes: clientesPorQueda.get(chaveDe(p)) } : p));
}

let ponsFora = null; // null = ainda não leu
/** PONs fora agora, para quem acabou de entrar. null = sem leitura em dia (a tela não muda nada). */
export const ponsForaAgora = (agora = Date.now()) => (ponsFora && agora - Date.parse(situacao.atualizadoEm) < 10 * MIN ? ponsFora : null);

let situacao = { atualizadoEm: null, pops: [], pons: [] };
let estado = {};
const guardarEstado = () => { try { fs.writeFileSync(ARQUIVO_ESTADO, JSON.stringify(estado), { mode: 0o600 }); } catch (e) { console.error("[zabbix] estado:", e?.message); } };

/** Última leitura, para a tela. Leitura com mais de 10 min não vale: some, em vez de parecer atual. */
export const situacaoZabbix = (agora = Date.now()) => {
    const emDia = situacao.atualizadoEm && agora - Date.parse(situacao.atualizadoEm) < 10 * MIN;
    return { configurado: zabbixConfigurado(), atualizadoEm: situacao.atualizadoEm, pops: emDia ? situacao.pops : [], pons: emDia ? situacao.pons : [] };
};

export async function cicloZabbix({ aoAquecer, aoNormalizar, aoMudarPons } = {}) {
    if (Date.now() - baseEm > 6 * HORA) await renovarBase();
    const [leituras, gatilhos] = await Promise.all([
        consultar("item.get", { output: ["lastvalue", "lastclock"], itemids: sensores.map((s) => s.itemid) }),
        // Sem "search": junto com "searchByAny" o Zabbix passa a ignorar o filtro e devolve todas as PONs, com ou sem problema.
        consultar("trigger.get", { output: ["description", "lastchange", "value"], filter: { value: 1, status: 0 }, monitored: true, selectHosts: ["name"], expandDescription: true }),
    ]);
    const popDe = new Map(sensores.map((s) => [s.itemid, s.pop]));
    const pops = situacaoDosPops(leituras.map((l) => ({ ...l, pop: popDe.get(l.itemid) })), base);
    const r = avaliarAlertas(pops, estado);
    estado = r.estado;
    guardarEstado();
    let pons = ponsComProblema(gatilhos);
    // Sem a contagem o aviso ainda vale: sai sem o número de clientes.
    try { pons = await contarClientes(pons); } catch (e) { console.warn("[zabbix] clientes da PON:", e?.message); }
    situacao = { atualizadoEm: new Date().toISOString(), pops: pops.map((p) => ({ ...p, nivel: estado[p.pop]?.nivel ?? null })), pons: pons.map(({ equipamento, ...p }) => p) };
    const fora = ponsParaAvisar(pons);
    if (JSON.stringify(fora) !== JSON.stringify(ponsFora)) { ponsFora = fora; aoMudarPons?.(fora); }
    r.surgiu.forEach((x) => aoAquecer?.(x));
    r.normalizou.forEach((x) => aoNormalizar?.(x));
    return situacao;
}

export function iniciarMonitorZabbix(avisos) {
    try { estado = JSON.parse(fs.readFileSync(ARQUIVO_ESTADO, "utf8")) || {}; } catch { estado = {}; }
    let rodando = false, falhou = false;
    const rodar = async () => {
        if (rodando || !zabbixConfigurado()) return;
        rodando = true;
        try { await cicloZabbix(avisos); if (falhou) console.log("[zabbix] leitura voltou."); falhou = false; }
        catch (e) { if (!falhou) console.error("[zabbix] leitura falhou:", e?.message); falhou = true; }
        finally { rodando = false; }
    };
    setTimeout(rodar, 15_000).unref();
    setInterval(rodar, 2 * MIN).unref();
}
