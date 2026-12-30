import test from 'node:test';
import assert from 'node:assert/strict';
import { registrarWorkspace, registrarSom, listarWorkspace, removerWorkspace, pedidoDeVolume } from './workspacePresenceService.js';

const abrir = (id, usuarioId) => registrarWorkspace(id, { usuarioId, empresaId: 1, versao: '0.6.98' });

test('volume do Workspace: guarda o nível de cada conexão e mostra o menor por pessoa', () => {
    abrir('s1', 10);
    abrir('s2', 10);
    assert.equal(listarWorkspace(1)[0].volume, null); // ainda sem informação
    registrarSom('s1', { mudo: false, sessoes: 1, nivel: 80 });
    registrarSom('s2', { mudo: false, sessoes: 1, nivel: 35 });
    assert.equal(listarWorkspace(1)[0].volume, 35);
    removerWorkspace('s1');
    removerWorkspace('s2');
});

test('volume inválido ou ausente vira "sem informação" (versão antiga do app não manda nível)', () => {
    abrir('s3', 11);
    for (const nivel of [undefined, null, -1, 101, 'abc', NaN]) {
        registrarSom('s3', { mudo: false, sessoes: 1, nivel });
        assert.equal(listarWorkspace(1).find((p) => p.usuario_id === 11).volume, null);
    }
    registrarSom('s3', { mudo: false, sessoes: 1, nivel: 0 }); // zero é um volume de verdade
    assert.equal(listarWorkspace(1).find((p) => p.usuario_id === 11).volume, 0);
    removerWorkspace('s3');
});

test('volume do Microsip Audio Agent vem à parte do Workspace', () => {
    registrarWorkspace('ag1', { usuarioId: 21, empresaId: 7, versao: '0.7.48' });
    let p = listarWorkspace(7).find((u) => u.usuario_id === 21);
    assert.equal(p.agente_som, 'sem-info');
    assert.equal(p.agente_volume, null);
    registrarSom('ag1', { mudo: false, sessoes: 0, nivel: null, agente: { sessoes: 1, nivel: 64, mudo: false } });
    p = listarWorkspace(7).find((u) => u.usuario_id === 21);
    assert.equal(p.agente_som, 'ok');
    assert.equal(p.agente_volume, 64);
    assert.equal(p.volume, null);
    registrarSom('ag1', { mudo: false, sessoes: 1, nivel: 90, agente: { sessoes: 1, nivel: 0, mudo: true } });
    p = listarWorkspace(7).find((u) => u.usuario_id === 21);
    assert.equal(p.agente_som, 'mudo');
    assert.equal(p.agente_volume, 0);
    registrarSom('ag1', { mudo: false, sessoes: 1, nivel: 90, agente: null });
    assert.equal(listarWorkspace(7).find((u) => u.usuario_id === 21).agente_som, 'sem-info');
    removerWorkspace('ag1');
});

test("pedido de volume: o do Windows vai até o teto e nunca baixa; o comum continua igual", () => {
    assert.deepEqual(pedidoDeVolume({ nivel: 100, windows: true, exato: true }), { nivel: 60, exato: false, windows: true });
    assert.deepEqual(pedidoDeVolume({ nivel: 30, windows: true }), { nivel: 30, exato: false, windows: true });
    assert.deepEqual(pedidoDeVolume({ nivel: 100 }), { nivel: 100, exato: false });
    assert.deepEqual(pedidoDeVolume({ nivel: 1, exato: true, windows: "true" }), { nivel: 5, exato: true });
});
