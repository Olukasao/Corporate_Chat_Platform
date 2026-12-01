import test from 'node:test';
import assert from 'node:assert/strict';
import { registrarWorkspace, registrarSom, listarWorkspace, removerWorkspace } from './workspacePresenceService.js';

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
