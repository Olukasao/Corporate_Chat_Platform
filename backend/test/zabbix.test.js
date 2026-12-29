import test from "node:test";
import assert from "node:assert/strict";
import { avaliarAlertas, clientesAntesDaQueda, ponsParaAvisar, montarBase, ponsComProblema, sensorDeAmbiente, situacaoDosPops } from "../src/services/zabbixService.js";

const MIN = 60_000, HORA = 60 * MIN, AGORA = Date.parse("2026-12-24T06:30:00Z");
const tendencia = (itemid, v, dias = 14) => Array.from({ length: dias * 24 }, (_, k) => ({ itemid, clock: String((AGORA - (k + 1) * HORA) / 1000), value_avg: String(v) }));
const leitura = (itemid, v, pop = "DAS", minutos = 2) => ({ itemid, pop, lastvalue: String(v), lastclock: String((AGORA - minutos * MIN) / 1000) });

test("só sensores que refletem a sala", () => {
    assert.ok(["[ SLOT 4 - H803GPFD ] Temperatura", "[ MPU: 0 ] Temperatura", 'Sensor "Chassis_Inlet": Temperatura Atual'].every(sensorDeAmbiente));
    assert.ok(!["[ XGigabitEthernet0/0/1 ] Temperatura do Módulo SFP", "[ GPON 0/1/0 ] Temperatura"].some(sensorDeAmbiente));
});
test("quanto o POP passa do normal: mediana dos sensores, sem leitura velha nem sensor sem histórico", () => {
    const base = montarBase([...tendencia("a", 39), ...tendencia("b", 42), ...tendencia("c", 30), ...tendencia("novo", 30, 1)], AGORA);
    const pop = (l) => situacaoDosPops(l, base, AGORA);
    assert.deepEqual(pop([leitura("a", 53), leitura("b", 54), leitura("c", 41)]), [{ pop: "DAS", sensores: 3, acima: 12, temperatura: 54, normal: 42 }]);
    assert.equal(pop([leitura("a", 80), leitura("b", 42), leitura("c", 30)])[0].acima, 0); // um sensor só não dispara
    assert.deepEqual(pop([leitura("a", 53, "DAS", 45), leitura("novo", 60), leitura("b", 0)]), []);
});
test("avisa uma vez depois de 10 min, avisa de novo se piorar e avisa quando normaliza", () => {
    const p = (acima) => [{ pop: "DAS", acima, temperatura: 40 + acima, normal: 40 }];
    let r = avaliarAlertas(p(11), {}, AGORA);
    assert.equal(r.surgiu.length, 0);
    r = avaliarAlertas(p(11), r.estado, AGORA + 10 * MIN);
    assert.equal(r.surgiu[0].nivel, "alerta");
    r = avaliarAlertas(p(12), r.estado, AGORA + 12 * MIN);
    assert.equal(r.surgiu.length, 0);
    r = avaliarAlertas(p(16), r.estado, AGORA + 14 * MIN);
    assert.equal(r.surgiu[0].nivel, "critico");
    assert.equal(avaliarAlertas([], r.estado, AGORA + 15 * MIN).estado.DAS.nivel, "critico"); // sem leitura não encerra
    r = avaliarAlertas(p(7), r.estado, AGORA + 16 * MIN);
    assert.deepEqual([r.normalizou.length, r.estado.DAS.nivel], [0, "critico"]);
    r = avaliarAlertas(p(5), r.estado, AGORA + 60 * MIN);
    assert.deepEqual([r.normalizou[0].pico, r.normalizou[0].duracaoMs, r.estado], [56, 60 * MIN, {}]);
});
test("pico curto não avisa", () => {
    const p = (acima) => [{ pop: "PV", acima, temperatura: 40, normal: 30 }];
    const r = avaliarAlertas(p(3), avaliarAlertas(p(12), {}, AGORA).estado, AGORA + 4 * MIN);
    assert.deepEqual([r.surgiu, r.normalizou, r.estado], [[], [], {}]);
});
test("PONs com problema usam o nome da OLT Cloud; fora vale mais que erros", () => {
    const g = (name, description, value = "1") => ({ hosts: [{ name }], description, value, lastchange: "1798545575" });
    assert.deepEqual(ponsComProblema([
        g("OLT_Huawei_POP_FMO", "OLT_Huawei_POP_FMO - Porta PON 0/3/13 Down"),
        g("OLT_Huawei_POP_FMO", 'Interface GPON 0/3/13: Taxa de Erros na Interface foi Maior que {$IF.ERRORS.WARN:"GPON 0/3/13"} nos Últimos 5m'),
        g("OLT_Huawei_PV_02", "Interface GPON 0/4/0: Taxa de Erros na Interface foi Maior que x"),
        g("OLT_Huawei_POP_DAS", "OLT_Huawei_POP_DAS - Temperatura na Porta PON 0/5/5 Superior a 50ºC"),
        g("OLT_Huawei_PV_02", "OLT_Huawei_PV_02 - Porta PON 0/1/0 Down", "0"),
        g("SW_CORE_40G_DAS", "Porta PON 0/1/1 Down"),
    ]).map((p) => [p.olt, p.slot, p.pon, p.tipo]), [["GPON-OLT-MRT-001", "3", "13", "fora"], ["GPON-OLT-PV-001", "4", "0", "erros"]]);
});

test("clientes antes da queda: maior leitura da última hora, sem contar o depois", () => {
    const desde = "2026-12-29T11:59:00.000Z", l = (iso, v) => ({ clock: String(Date.parse(iso) / 1000), value: String(v) });
    assert.equal(clientesAntesDaQueda([l("2026-12-29T09:00:00Z", 50), l("2026-12-29T11:50:00Z", 20), l("2026-12-29T11:58:00Z", 7), l("2026-12-29T12:02:00Z", 99)], desde), 20);
    assert.equal(clientesAntesDaQueda([], desde), null);
});
test("só avisa PON fora recente e com clientes; sem contagem avisa mesmo assim", () => {
    const agora = Date.parse("2026-12-29T13:00:00Z"), p = (pon, clientes, desde = "2026-12-29T11:59:00.000Z", tipo = "fora") => ({ equipamento: "x", pop: "FMO", olt: "O", slot: "3", pon, tipo, desde, clientes });
    assert.deepEqual(ponsParaAvisar([p("13", 2), p("14", 20), p("1", 0), p("2", 1), p("3", 30, "2026-08-31T20:14:00.000Z"), p("4", 30, undefined, "erros"), p("5")], agora).map((x) => [x.pon, x.clientes]), [["14", 20], ["13", 2], ["5", null]]);
});
