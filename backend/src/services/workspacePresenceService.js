// Quem está com o aplicativo Acessa Workspace aberto agora. Fica só em memória: cada conexão do app
// se anuncia pelo socket (identidade conferida pelo token) e sai da lista ao desconectar.
const conexoes = new Map(); // socket.id -> { usuarioId, empresaId, versao, desde }

const versaoValida = (v) => (typeof v === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(v) ? v : null);

export function registrarWorkspace(socketId, { usuarioId, empresaId, versao, dispositivo = null }) {
    const atual = conexoes.get(socketId);
    conexoes.set(socketId, {
        usuarioId: Number(usuarioId),
        empresaId: Number(empresaId),
        versao: versaoValida(versao),
        dispositivo,
        desde: atual?.desde || new Date().toISOString(),
    });
}

/** O app informou o estado do som no Windows (mudo ou não). `sessoes` = quantas vezes o Windows já registrou som do app. */
export function registrarSom(socketId, { mudo, sessoes, nivel, agente }) {
    const atual = conexoes.get(socketId);
    if (!atual) return false;
    const n = Number(nivel);
    // Microsip Audio Agent do mesmo PC (o Workspace lê o volume dele no Windows). null = o Windows ainda não registrou som do agente.
    const an = Number(agente?.nivel);
    atual.agenteSom = agente && Number(agente.sessoes) > 0
        ? { mudo: agente.mudo === true, nivel: agente.nivel !== null && agente.nivel !== undefined && Number.isFinite(an) && an >= 0 && an <= 100 ? Math.round(an) : null }
        : null;
    atual.som = { mudo: mudo === true, sessoes: Math.max(0, Math.min(99, Number(sessoes) || 0)), nivel: nivel !== null && nivel !== undefined && Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null, em: new Date().toISOString() };
    return true;
}

export function removerWorkspace(socketId) {
    const atual = conexoes.get(socketId);
    conexoes.delete(socketId);
    return atual || null;
}

/** Identificadores de computador que estão conectados agora (para marcar "online" na lista de computadores). */
export function dispositivosOnline(empresaId) {
    const ids = new Set();
    for (const c of conexoes.values()) if (c.empresaId === Number(empresaId) && c.dispositivo) ids.add(`${c.usuarioId}:${c.dispositivo}`);
    return ids;
}

/** Uma linha por usuário: a conexão mais antiga dá o "desde", a versão mais nova é a exibida. */
export function listarWorkspace(empresaId) {
    const porUsuario = new Map();
    for (const c of conexoes.values()) {
        if (c.empresaId !== Number(empresaId)) continue;
        const u = porUsuario.get(c.usuarioId) || { usuario_id: c.usuarioId, versoes: new Set(), desde: c.desde, janelas: 0, som: "sem-info", volume: null, agenteSom: "sem-info", agenteVolume: null };
        if (c.som) u.som = c.som.mudo ? "mudo" : u.som === "mudo" ? "mudo" : c.som.sessoes ? "ok" : u.som;
        if (c.som && c.som.nivel !== null && c.som.nivel !== undefined) u.volume = u.volume === null ? c.som.nivel : Math.min(u.volume, c.som.nivel);
        if (c.agenteSom) {
            u.agenteSom = c.agenteSom.mudo || u.agenteSom === "mudo" ? "mudo" : "ok";
            if (c.agenteSom.nivel !== null) u.agenteVolume = u.agenteVolume === null ? c.agenteSom.nivel : Math.min(u.agenteVolume, c.agenteSom.nivel);
        }
        if (c.versao) u.versoes.add(c.versao);
        if (c.desde < u.desde) u.desde = c.desde;
        u.janelas += 1;
        porUsuario.set(c.usuarioId, u);
    }
    return [...porUsuario.values()].map((u) => ({
        usuario_id: u.usuario_id,
        versoes: [...u.versoes].sort(compararVersao).reverse(),
        desde: u.desde,
        janelas: u.janelas,
        som: u.som,
        volume: u.volume,
        agente_som: u.agenteSom,
        agente_volume: u.agenteVolume,
    }));
}

export function compararVersao(a, b) {
    const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
}

/** Teto do volume geral do Windows no pedido para uma pessoa: ele vale para tudo no PC, inclusive fone no ouvido. */
export const VOLUME_WINDOWS_MAXIMO = 60;

/** Pedido de volume do Admin para uma pessoa -> o que vai para o app. `windows` só sobe (nunca "exato") e respeita o teto. */
export function pedidoDeVolume({ nivel, exato, windows } = {}) {
    const geral = windows === true;
    const ex = !geral && exato === true;
    const n = Math.max(ex ? 5 : 10, Math.min(geral ? VOLUME_WINDOWS_MAXIMO : 100, Math.trunc(Number(nivel)) || 100));
    return geral ? { nivel: n, exato: false, windows: true } : { nivel: n, exato: ex };
}
