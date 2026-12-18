import { describe, expect, it, vi } from "vitest";
import { iniciarAvisoAdminLoginFalhas, normalizarFalhas, SALA_SEGURANCA_SITE } from "./adminLoginFalhasService.js";

describe("normalizarFalhas", () => {
    it("ordena por id e descarta itens sem id", () => {
        const r = normalizarFalhas({ ultimoId: 9, items: [{ id: 9, ip: "1.2.3.4" }, { id: 7, bloqueado: true }, { id: "x" }] });
        expect(r.ultimoId).toBe(9);
        expect(r.itens.map((i) => i.id)).toEqual([7, 9]);
        expect(r.itens[0].bloqueado).toBe(true);
    });
});

describe("iniciarAvisoAdminLoginFalhas", () => {
    it("1a leitura só guarda o id; as seguintes avisam a sala do dono", async () => {
        vi.useFakeTimers();
        process.env.CONTRATACOES_FEED_TOKEN = "t";
        const emit = vi.fn();
        const io = { to: vi.fn(() => ({ emit })) };
        const respostas = [
            { ultimoId: 5, items: [] },
            { ultimoId: 6, items: [{ id: 6, email: "in***@x.com", ip: "203.0.113.9", quando: "2026-12-18T11:00:00Z" }] },
        ];
        const urls = [];
        const buscar = vi.fn(async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => respostas.shift() ?? { ultimoId: 6, items: [] } }; });
        const parar = iniciarAvisoAdminLoginFalhas(io, { buscar });
        await vi.advanceTimersByTimeAsync(3_000);
        expect(emit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(urls[1]).toMatch(/\?depois=5$/);
        expect(io.to).toHaveBeenCalledWith(SALA_SEGURANCA_SITE);
        expect(emit).toHaveBeenCalledWith("seguranca:admin-login-falha", { itens: [expect.objectContaining({ id: 6, ip: "203.0.113.9" })] });
        parar();
        vi.useRealTimers();
    });
});
