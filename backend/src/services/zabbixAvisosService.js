// Os mesmos avisos que o Zabbix manda no Telegram (SOMENTE LEITURA). Regras copiadas das ações
// "Alertas Acesso" e "Backbone" em 29/12/2026: estes grupos, gravidade média ou maior, problema e volta.
// Conferido no mesmo período: 617 eventos lidos aqui, 616 mensagens no Telegram.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { consultar, EQUIPAMENTOS, zabbixConfigurado } from "./zabbixService.js";

const GRUPOS = ["AcessaNet/OLTs", "AcessaNet/BGP", "AcessaNet/BRAS", "AcessaNet/CGNAT", "AcessaNet/Switches"];
const GRAVIDADE_MINIMA = 3;
const MIN = 60_000, HORAS_LISTA = 48;
const ARQUIVO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../cache/zabbix-avisos.json");

/** Evento do Zabbix -> aviso da tela. null = abaixo da gravidade que vai para o Telegram. Puro. */
export const montarAviso = (e) => {
    const gravidade = Number(e.relatedObject?.priority);
    if (!(gravidade >= GRAVIDADE_MINIMA)) return null; // a volta vem com gravidade 0: vale a do gatilho
    const equipamento = String(e.hosts?.[0]?.name ?? "Equipamento"), nome = String(e.name ?? "");
    const texto = (nome.startsWith(equipamento) ? nome.slice(equipamento.length).replace(/^\s*-\s*/, "") : nome).trim();
    const pon = /Porta PON 0\/(\d+\/\d+) Down/i.exec(nome)?.[1], olt = EQUIPAMENTOS[equipamento]?.olt;
    return {
        id: String(e.eventid), gatilho: String(e.objectid), voltou: String(e.value) === "0", gravidade, equipamento, texto,
        quando: new Date(Number(e.clock) * 1000).toISOString(),
        ...(pon && olt ? { pon: { olt, slotPon: pon } } : {}),
    };
};
/** Junta cada problema com a volta dele, do mais novo para o mais antigo. Puro. */
export const montarLista = (avisos) => {
    const abertos = new Map(), lista = [];
    for (const a of [...avisos].sort((x, y) => Date.parse(x.quando) - Date.parse(y.quando) || Number(x.id) - Number(y.id))) {
        if (!a.voltou) { const linha = { id: a.id, gravidade: a.gravidade, equipamento: a.equipamento, texto: a.texto, inicio: a.quando, fim: null }; abertos.set(a.gatilho, linha); lista.push(linha); continue; }
        const linha = abertos.get(a.gatilho);
        if (linha) { linha.fim = a.quando; abertos.delete(a.gatilho); }
    }
    return lista.reverse();
};

let avisos = new Map(), ultimoId = 0, atualizadoEm = null, grupos = null;
export const avisosZabbix = (agora = Date.now()) => ({
    configurado: zabbixConfigurado(), atualizadoEm, atrasado: !atualizadoEm || agora - Date.parse(atualizadoEm) > 5 * MIN,
    horas: HORAS_LISTA, avisos: montarLista(avisos.values()),
});

export async function cicloAvisos({ aoSurgir } = {}) {
    if (!grupos) {
        const achados = (await consultar("hostgroup.get", { output: ["groupid"], filter: { name: GRUPOS } })).map((g) => g.groupid);
        if (!achados.length) throw new Error("grupos do Zabbix não encontrados");
        grupos = achados;
    }
    const agora = Date.now(), primeira = !atualizadoEm;
    // Depois da primeira leitura, relê uma folga: evento pode ser gravado com atraso. Parado por mais tempo, cobre o intervalo todo.
    const desde = primeira ? agora - HORAS_LISTA * 60 * MIN : Date.parse(atualizadoEm) - 10 * MIN;
    const eventos = await consultar("event.get", {
        output: ["eventid", "clock", "name", "value", "objectid"], groupids: grupos, source: 0, object: 0, value: [0, 1], suppressed: false,
        time_from: Math.floor(desde / 1000), selectHosts: ["name"], selectRelatedObject: ["priority"], sortfield: ["clock", "eventid"], sortorder: "DESC", limit: 3000,
    });
    const lidos = eventos.map(montarAviso).filter(Boolean);
    // Só avisa o que é novo desde a última leitura; ao reiniciar o chat, no máximo a última meia hora.
    const novos = ultimoId ? lidos.filter((a) => Number(a.id) > ultimoId && !avisos.has(a.id) && agora - Date.parse(a.quando) < 30 * MIN).reverse() : [];
    for (const a of lidos) avisos.set(a.id, a);
    for (const [id, a] of avisos) if (agora - Date.parse(a.quando) > HORAS_LISTA * 60 * MIN) avisos.delete(id);
    const maior = lidos.reduce((m, a) => Math.max(m, Number(a.id)), ultimoId);
    if (maior !== ultimoId) { ultimoId = maior; try { fs.writeFileSync(ARQUIVO, JSON.stringify({ ultimoId }), { mode: 0o600 }); } catch (e) { console.error("[zabbix] avisos:", e?.message); } }
    atualizadoEm = new Date(agora).toISOString();
    if (novos.length) aoSurgir?.(novos);
    return novos;
}

export function iniciarAvisosZabbix(opcoes) {
    try { ultimoId = Number(JSON.parse(fs.readFileSync(ARQUIVO, "utf8")).ultimoId) || 0; } catch { ultimoId = 0; }
    let rodando = false, falhou = false;
    const rodar = async () => {
        if (rodando || !zabbixConfigurado()) return;
        rodando = true;
        try { await cicloAvisos(opcoes); if (falhou) console.log("[zabbix] avisos voltaram."); falhou = false; }
        catch (e) { if (!falhou) console.error("[zabbix] avisos falharam:", e?.message); falhou = true; }
        finally { rodando = false; }
    };
    setTimeout(rodar, 20_000).unref();
    setInterval(rodar, 30_000).unref();
}
