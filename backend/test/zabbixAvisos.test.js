import test from "node:test";
import assert from "node:assert/strict";
import { montarAviso, montarLista } from "../src/services/zabbixAvisosService.js";

const e = (eventid, value, clock, extra = {}) => ({ eventid, value, clock: String(clock), objectid: "9", name: "OLT_Huawei_POP_FMO - Porta PON 0/3/14 Down", hosts: [{ name: "OLT_Huawei_POP_FMO" }], relatedObject: { priority: "5" }, ...extra });
test("aviso sem o equipamento repetido, com a PON da OLT Cloud; a volta usa a gravidade do gatilho", () => {
    const a = montarAviso(e("1", "0", 1798545576, { severity: "0" }));
    assert.deepEqual([a.texto, a.voltou, a.gravidade, a.pon], ["Porta PON 0/3/14 Down", true, 5, { olt: "GPON-OLT-MRT-001", slotPon: "3/14" }]);
    assert.equal(montarAviso(e("1", "1", 1, { relatedObject: { priority: "2" } })), null);
    assert.equal(montarAviso(e("1", "1", 1, { relatedObject: [] })), null);
    assert.equal(montarAviso(e("1", "1", 1, { name: "[ Eth-Trunk2.2004 ]: Desconexão PPPoE", hosts: [{ name: "BRAS.LRJ1.GRU" }] })).texto, "[ Eth-Trunk2.2004 ]: Desconexão PPPoE");
});
test("lista junta problema e volta; caiu de novo vira outra linha; volta sem o início não aparece", () => {
    const l = montarLista([e("4", "1", 400), e("2", "1", 200), e("3", "0", 300), e("1", "0", 100)].map(montarAviso));
    assert.deepEqual(l.map((x) => [x.id, x.fim && Date.parse(x.fim) / 1000]), [["4", null], ["2", 300]]);
});
