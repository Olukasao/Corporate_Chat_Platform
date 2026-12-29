// Onde deve estar o rompimento: separa as caixas (CTO) de uma PON em "fora", "parte fora" e "funcionando".
// A caixa vem do apelido da ONU ("..._CTO05_P2_..."), porque o cadastro de CTOs da OLT Cloud quase não liga clientes.
// Em 193 quedas de dezembro/2026, 174 levaram a PON inteira; nas demais, só metade seguia a ordem da distância:
// a PON tem ramais, então o trecho exato só é dito quando a ordem confirma.
import { equipamentosDaPonComApelido } from "./oltCloudService.js";
import { lerDataOlt, listarTodosEquipamentos } from "./oltInsightsService.js";
import { coordenadasGuardadas } from "./oltMapaService.js";

const FOLGA_MS = 15 * 60_000;
const RAIO_M = 2500;
const mediana = (v) => { const o = [...v].sort((a, b) => a - b); return o.length ? o[Math.floor((o.length - 1) / 2)] : null; };
const metros = (a, b) => Math.hypot((a[0] - b[0]) * 111_320, (a[1] - b[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));

/** "..._CTO05_P2_NOME" -> 5. "CTOSN" (sem número) e apelido fora do padrão -> null. O prefixo "CTO#"/"CTO_" não é a caixa. Puro. */
export const caixaDoApelido = (apelido) => {
    const t = String(apelido ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().slice(4);
    const m = /(?:^|[_ #])CTO?[_ ]?0*(\d{1,3})(?=[_ :]|$)/.exec(t);
    return m && Number(m[1]) > 0 ? Number(m[1]) : null;
};

/** Rua e número da caixa, sem o nome do cliente (que vem depois da caixa no apelido). Puro. */
export const localDoApelido = (apelido) => {
    const m = /^[^A-Z]*(?:CTO|CA)[_#](.*?)_CTO?[_ ]?\d{1,3}(?=[_ :]|$)/i.exec(String(apelido ?? ""));
    return m ? m[1].replace(/^.*#/, "").replace(/^[A-Z]{3}_/, "").replace(/_/g, " ").trim().slice(0, 60) : "";
};

/** Parou: ninguém no ar, ou quase ninguém (o estado de uma ou outra ONU demora a mudar na OLT Cloud). */
const caixaParou = (g) => g.online === 0 || (g.fora >= 4 && g.fora / (g.fora + g.online) >= 0.8);
const nomeCaixa = (c) => `CTO ${String(c.caixa).padStart(2, "0")}`;
const km = (m) => `${(m / 1000).toFixed(1).replace(".", ",")} km`;
const listaDe = (cs) => cs.length < 2 ? cs.map(nomeCaixa).join("") : `${cs.slice(0, -1).map(nomeCaixa).join(", ")} e ${nomeCaixa(cs.at(-1))}`;

/** A frase para o técnico, sem afirmar mais do que os dados mostram. Puro. */
export const lerRompimento = (caixas, { semEnergia, loss, foraSemCaixa }) => {
    const paradas = caixas.filter((c) => c.estado === "fora");
    // Caixa em que só se conhece um cliente: pode ser o cabo dele. Só pesa se não houver outra com mais clientes fora.
    const firmes = paradas.filter((c) => c.fora > 1), fora = firmes.length || paradas.length > 1 ? (firmes.length ? firmes : paradas) : [];
    const parte = caixas.filter((c) => c.estado === "parte"), ok = caixas.filter((c) => c.estado === "funcionando");
    const comDist = (l) => l.filter((c) => c.distancia).sort((a, b) => a.distancia - b.distancia);
    if (!semEnergia && !loss) return { tipo: "sem_queda", texto: "Nenhum cliente desta PON segue fora por causa desta queda." };
    if (semEnergia > loss * 2) return { tipo: "energia", texto: "A maioria está sem energia, não com a fibra cortada. Confirme a falta de luz antes de procurar rompimento." };
    if (!fora.length && paradas.length) return { tipo: "cliente", texto: `Em ${nomeCaixa(paradas[0])} só se conhece um cliente, e ele está fora${parte.length ? `; ${listaDe(parte)} ${parte.length > 1 ? "têm" : "tem"} clientes fora e funcionando` : ""}. Pode ser só o cabo do cliente: teste nele antes de procurar rompimento.` };
    if (!fora.length && !parte.length) return { tipo: "inconclusivo", texto: `Os ${foraSemCaixa} clientes fora estão sem o número da caixa no cadastro. Não dá para apontar o trecho.` };
    if (!fora.length) return { tipo: "parcial", texto: `Nenhuma caixa parou inteira: ${listaDe(parte)} ${parte.length > 1 ? "têm" : "tem"} clientes fora e clientes funcionando. O cabo principal deve estar bom; comece dentro da caixa e nos cabos dos clientes.` };
    const perto = comDist(fora)[0];
    if (!ok.length && !parte.length) {
        return caixas.length < 2
            ? { tipo: "inconclusivo", texto: `Só ${nomeCaixa(fora[0])} aparece no cadastro desta PON, e está fora. Falta outra caixa para comparar.` }
            : { tipo: "tronco", texto: `Todas as ${caixas.length} caixas estão fora. O problema deve estar antes da primeira: comece na OLT e siga até ${perto ? `${nomeCaixa(perto)}, a mais próxima (${km(perto.distancia)} de fibra)` : "a primeira caixa"}.` };
    }
    if (fora.length === 1) return { tipo: "caixa", comecar: fora[0].caixa, texto: `Só ${nomeCaixa(fora[0])} parou por inteiro. Comece nela e no cabo que chega até ela.` };
    const vivas = comDist([...ok, ...parte]), ultima = vivas.at(-1);
    const todasMedidas = comDist(fora).length === fora.length && vivas.length === ok.length + parte.length;
    if (todasMedidas && ultima.distancia < perto.distancia) {
        return { tipo: "trecho", comecar: perto.caixa, entre: [ultima.caixa, perto.caixa], texto: `Provável trecho: entre ${nomeCaixa(ultima)} (${km(ultima.distancia)}, com clientes funcionando) e ${nomeCaixa(perto)} (${km(perto.distancia)}, fora). Todas as caixas depois dela estão fora.` };
    }
    if (perto) return { tipo: "ramal", comecar: perto.caixa, texto: `${listaDe(fora)} estão fora, com outras caixas funcionando: parece um ramal. Comece por ${nomeCaixa(perto)}, a mais próxima da OLT entre as que têm distância medida (${km(perto.distancia)} de fibra).` };
    return { tipo: "ramal", texto: `${listaDe(fora)} estão fora, com outras caixas funcionando: parece um ramal. Sem distância medida, compare no mapa as caixas fora com as que funcionam.` };
};

/** equipamentos: a PON inteira ({ contrato, status, ultimaQueda, apelido, distancia }). `desdeMs`: início da queda. Puro. */
export const analisarRompimento = (equipamentos, coordenadas, desdeMs) => {
    const grupos = new Map(), posDe = (e) => { const c = coordenadas.get(String(e.contrato ?? "")); return c && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null; };
    let semEnergia = 0, loss = 0, foraSemCaixa = 0, jaEstavamFora = 0, semCaixa = 0;
    for (const e of equipamentos) {
        const online = String(e.status ?? "").trim().toLowerCase() === "online", energia = /energia|power/i.test(String(e.status ?? ""));
        const fora = energia || /loss/i.test(String(e.status ?? ""));
        if (!fora && !online) continue; // inativa ou desabilitada na OLT
        const caiu = lerDataOlt(e.ultimaQueda);
        // Fora desde antes da queda (cliente que desligou a ONU há meses): não diz nada sobre este rompimento.
        if (fora && (caiu === null || caiu < desdeMs - FOLGA_MS)) { jaEstavamFora += 1; continue; }
        if (energia) semEnergia += 1; else if (fora) loss += 1;
        const caixa = caixaDoApelido(e.apelido);
        if (caixa === null) { semCaixa += 1; if (fora) foraSemCaixa += 1; continue; }
        const g = grupos.get(caixa) ?? grupos.set(caixa, { caixa, online: 0, fora: 0, semEnergia: 0, dist: [], pos: [], locais: [] }).get(caixa);
        if (fora) g.fora += 1; else g.online += 1;
        if (energia) g.semEnergia += 1;
        if (e.distancia > 0) g.dist.push(e.distancia);
        const p = posDe(e); if (p) g.pos.push(p);
        const l = localDoApelido(e.apelido); if (l) g.locais.push(l);
    }
    const todas = [...grupos.values()].flatMap((g) => g.pos);
    const meio = todas.length ? [mediana(todas.map((p) => p[0])), mediana(todas.map((p) => p[1]))] : null;
    const caixas = [...grupos.values()].map((g) => {
        // Endereço que o SGP não achou cai no centro da cidade: longe do miolo da PON não serve.
        const perto = g.pos.filter((p) => metros(p, meio) <= RAIO_M);
        const votos = new Map(); for (const l of g.locais) votos.set(l, (votos.get(l) ?? 0) + 1);
        return {
            caixa: g.caixa, estado: !g.fora ? "funcionando" : caixaParou(g) ? "fora" : "parte",
            fora: g.fora, semEnergia: g.semEnergia, online: g.online,
            local: [...votos].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "",
            distancia: mediana(g.dist),
            pos: perto.length ? [mediana(perto.map((p) => p[0])), mediana(perto.map((p) => p[1]))] : null, casas: perto.length,
        };
    }).sort((a, b) => a.caixa - b.caixa);
    return { caixas, semEnergia, loss, foraSemCaixa, semCaixa, jaEstavamFora, leitura: lerRompimento(caixas, { semEnergia, loss, foraSemCaixa }) };
};

const TTL_MS = 20_000;
const cache = new Map();
/** Lê a PON na OLT Cloud agora. A distância some quando a ONU cai: usa a última guardada. null = OLT desconhecida. */
export const rompimentoDaPon = async ({ olt, slot, pon, desdeMs }) => {
    const chave = [olt, slot, pon, desdeMs].join("|"), hit = cache.get(chave);
    if (hit && Date.now() < hit.ate) return hit.promessa;
    if (cache.size > 200) cache.clear();
    const promessa = (async () => {
        const { equipamentos } = await listarTodosEquipamentos();
        const daPon = equipamentos.filter((e) => e.olt === olt && String(e.slot) === slot && String(e.pon) === pon);
        if (!daPon.length) return null;
        const guardada = new Map(daPon.map((e) => [e.serie, e.distancia]));
        const agora = await equipamentosDaPonComApelido({ oltId: daPon[0].oltId, slotPon: `${slot}/${pon}` });
        return { lidoEm: new Date().toISOString(), ...analisarRompimento(agora.map((e) => ({ ...e, distancia: e.distancia || guardada.get(e.serie) || null })), coordenadasGuardadas(), desdeMs) };
    })();
    cache.set(chave, { ate: Date.now() + TTL_MS, promessa });
    promessa.catch(() => cache.delete(chave));
    return promessa;
};
