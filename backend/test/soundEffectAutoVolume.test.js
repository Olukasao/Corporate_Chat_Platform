import test from "node:test";
import assert from "node:assert/strict";
import {
  CARLINHOS_USER_ID,
  deveAumentarVolumeAntesDoEfeito,
  pedidoDeVolumeParaEfeito,
} from "../src/services/soundEffectAutoVolume.js";

test("aumenta o volume automaticamente somente para o Carlinhos", () => {
  assert.equal(deveAumentarVolumeAntesDoEfeito({ id: CARLINHOS_USER_ID, nome: "Carlos" }), true);
  assert.equal(deveAumentarVolumeAntesDoEfeito({ id: 999, nome: "Carlinhos" }), false);
  assert.equal(deveAumentarVolumeAntesDoEfeito({ id: 10, nome: "Rafa" }), false);
  assert.equal(deveAumentarVolumeAntesDoEfeito(null), false);
});

test("o pedido automático sobe o Windows e os aplicativos para 100%", () => {
  assert.deepEqual(pedidoDeVolumeParaEfeito(), { nivel: 100, windows: true });
});
