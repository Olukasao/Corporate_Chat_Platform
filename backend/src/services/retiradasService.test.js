import test from "node:test";
import assert from "node:assert/strict";
import { validarEstado } from "./retiradasService.js";

test("validarEstado aceita o formato do painel e recusa lixo", () => {
    const ok = { sheets: [{ id: "s1", name: "Planilha", type: "retirada" }], orders: [{ id: "o1", sheetId: "s1", type: "retirada", status: "Pendente", data: {}, history: [] }] };
    assert.equal(validarEstado(ok), true);
    assert.equal(validarEstado({ orders: [], sheets: [] }), true);
    assert.equal(validarEstado(null), false);
    assert.equal(validarEstado({ orders: [{ id: "x" }], sheets: [] }), false);
    assert.equal(validarEstado({ orders: [], sheets: [{ id: "s", name: "n", type: "outro" }] }), false);
});
