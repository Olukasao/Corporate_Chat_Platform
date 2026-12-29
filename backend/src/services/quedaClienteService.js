// Aviso no topo da ficha da ligação: há queda na rede atingindo este cliente, ou perto dele?
// Junta o detector de quedas em massa (bairro e caixa), os alertas de PON da OLT Cloud e as PONs fora no Zabbix.
import { equipamentosDoContrato, listarIncidentesAtivos } from "./oltCloudService.js";
import { equipamentoResumo, lerDataOlt } from "./oltInsightsService.js";
import { quedasDoContrato } from "./oltQuedaMassaService.js";
import { situacaoZabbix } from "./zabbixService.js";

const PRAZO_MS = 8_000;
const iso = (v) => { const ms = lerDataOlt(v); return ms === null ? null : new Date(ms).toISOString(); };

/**
 * null = nada a avisar. `cliente`: "fora" (a conexão dele caiu junto), "online" (a área tem queda, ele não) ou
 * "desconhecido" (sem ONU na OLT Cloud ou sem resposta). `equipamentos` null = não deu para consultar. Puro.
 */
export const montarAvisoQueda = ({ equipamentos, membro = null, area = null, incidentes = [], pons = [] }) => {
    const lidos = equipamentos ?? [];
    const online = lidos.some((e) => /^online$/i.test(String(e.status).trim()));
    const cliente = online ? "online" : lidos.length || membro ? "fora" : "desconhecido";
    const daArea = (q) => ({ cliente, local: q.nome, desde: q.inicio, clientes: q.afetados, causa: q.leitura });
    if (membro && !online) return daArea(membro);
    const naPon = (olt, slot, pon) => !!pon && lidos.some((e) => e.olt === olt && e.slot === slot && e.pon === pon);
    const incidente = incidentes.find((i) => {
        const [slot, pon] = String(i.slotPon || "").split("/").map((x) => x.trim());
        return String(i.tipo).startsWith("pon_") && naPon(i.olt, slot, pon);
    });
    if (incidente) return { cliente, local: `PON ${incidente.slotPon} de ${incidente.olt}`, desde: iso(incidente.inicio), clientes: incidente.dispositivosAtivos ?? null, causa: incidente.tipo === "pon_no_power" ? "energia" : "fibra" };
    const fora = pons.find((p) => p.tipo === "fora" && naPon(p.olt, p.slot, p.pon));
    if (fora) return { cliente, local: `PON ${fora.slot}/${fora.pon} de ${fora.olt}`, desde: fora.desde, clientes: fora.clientes ?? null, causa: "fibra" };
    // Cliente fora por outro motivo no mesmo bairro: a queda é da área, mas ele não está na lista dela.
    const perto = membro ?? area;
    return perto ? { ...daArea(perto), cliente: cliente === "fora" ? "desconhecido" : cliente } : null;
};

const noPrazo = (p) => {
    let t;
    return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error("prazo")), PRAZO_MS); })]).finally(() => clearTimeout(t));
};

export async function avisoQuedaDoCliente(contrato, bairro = "") {
    if (!contrato) return null;
    // Cada fonte que falhar só deixa de contribuir: a ficha nunca espera nem quebra por causa do aviso.
    const [equipamentos, rede] = await Promise.all([
        noPrazo(equipamentosDoContrato(contrato)).then((l) => l.map((e) => equipamentoResumo(e)).filter((e) => e.contrato === contrato), () => null),
        noPrazo(listarIncidentesAtivos()).then((r) => r.incidentes, () => []),
    ]);
    return montarAvisoQueda({ equipamentos, ...quedasDoContrato(contrato, bairro), incidentes: rede, pons: situacaoZabbix().pons });
}
