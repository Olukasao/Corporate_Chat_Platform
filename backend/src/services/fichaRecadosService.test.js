import test from "node:test";
import assert from "node:assert/strict";
import { criarServicoFichaRecados } from "./fichaRecadosService.js";

const USUARIOS = [
    { id: 1, nome: "Lucas", setor_id: 1, setor: "NOC", empresa_id: 1 },
    { id: 2, nome: "Rafa", setor_id: 1, setor: "NOC", empresa_id: 1 },
    { id: 3, nome: "Ed", setor_id: 1, setor: "NOC", empresa_id: 1 },
    { id: 4, nome: "Sem Acesso", setor_id: 9, setor: "Dev", empresa_id: 1 },
];
const montar = () => {
    const sql = [], emitidos = [];
    const db = { query: async (q, p) => { sql.push([q, p]); return /FROM usuarios/.test(q) ? [USUARIOS] : [{ insertId: 7 }]; } };
    const io = { to: (sala) => ({ emit: (evento, dados) => emitidos.push([sala, evento, dados.recado]) }) };
    return { sql, emitidos, io, s: criarServicoFichaRecados({ db, podeFicha: async (u) => u.id !== 4 }) };
};
const lucas = { id: 1, empresa_id: 1 };

test("envia ao setor, menos para quem enviou, e guarda um destino por pessoa", async () => {
    const { s, io, sql, emitidos } = montar();
    assert.deepEqual(await s.enviar(lucas, { contrato: "3005", cliente: "Maria", texto: "  vê o\n sinal ", setorId: 1 }, io), { ok: true, pessoas: 2 });
    assert.deepEqual(emitidos.map((e) => e[0]), ["user_2", "user_3"]);
    assert.equal(emitidos[0][2].texto, "vê o sinal");
    assert.equal(emitidos[0][2].de, "Lucas");
    assert.deepEqual(sql.find(([q]) => /INSERT INTO ficha_recados_destinos/.test(q))[1], [[[7, 2], [7, 3]]]);
});
test("recusa sem recado, sem destino, com dois destinos ou contrato inválido", async () => {
    const { s, io, emitidos } = montar();
    for (const d of [{ contrato: "3005", texto: " ", usuarioId: 2 }, { contrato: "3005", texto: "a" }, { contrato: "3005", texto: "a", usuarioId: 2, setorId: 1 }, { contrato: "30x", texto: "a", usuarioId: 2 }])
        await assert.rejects(s.enviar(lucas, d, io), { status: 400 });
    assert.equal(emitidos.length, 0);
});
test("quem não pode abrir a ficha não aparece nem recebe", async () => {
    const { s, io } = montar();
    const d = await s.destinos(1, 1);
    assert.deepEqual(d.pessoas.map((p) => p.id), [2, 3]);
    assert.deepEqual(d.setores, [{ id: 1, nome: "NOC", pessoas: 2 }]);
    await assert.rejects(s.enviar(lucas, { contrato: "1", texto: "a", usuarioId: 4 }, io), { status: 404 });
});
test("limita a quantidade de envios seguidos", async () => {
    const { s, io } = montar();
    for (let i = 0; i < 15; i++) await s.enviar(lucas, { contrato: "1", texto: "a", usuarioId: 2 }, io);
    await assert.rejects(s.enviar(lucas, { contrato: "1", texto: "a", usuarioId: 2 }, io), { status: 429 });
});
