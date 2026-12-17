// Motor das pegadinhas visuais recebidas pelo socket (play-prank-effect / stop-prank-effect),
// porte do mesmo motor do Workspace para o chat interno WEB.
//  - É SÓ VISUAL: overlay por cima da tela, não mexe em dado, não força volume, não pisca branco.
//  - A pessoa SEMPRE sai sozinha por um X pequeno no canto inferior direito.
//  - Quem envia também corta de longe ("Parar" -> stop-prank-effect -> pararEfeitoPegadinha()).

const ID_RAIZ = "pegadinha-overlay";
const ID_ESTILO = "pegadinha-overlay-style";

let limpezaAtual = null;

const CSS = `
#${ID_RAIZ}{position:fixed;inset:0;z-index:2147483600;overflow:hidden;pointer-events:none;font-family:'Courier New',monospace;}
#${ID_RAIZ} canvas{position:absolute;inset:0;width:100%;height:100%;}
#${ID_RAIZ} .peg-scan{position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(0,0,0,.26) 0,rgba(0,0,0,.26) 1px,transparent 2px,transparent 3px);mix-blend-mode:multiply;}
#${ID_RAIZ} .peg-vinheta{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 52%,rgba(0,20,0,.5) 100%);}
#${ID_RAIZ} .peg-banner{position:absolute;top:0;left:0;right:0;padding:7px 14px;background:rgba(120,0,0,.82);color:#ff5151;font-weight:700;letter-spacing:2px;font-size:13px;text-transform:uppercase;text-shadow:0 0 8px #ff0000;box-shadow:0 0 22px rgba(255,0,0,.55);border-bottom:1px solid rgba(255,80,80,.6);white-space:nowrap;overflow:hidden;}
#${ID_RAIZ} .peg-term{position:absolute;left:12px;bottom:58px;max-width:min(92vw,620px);color:#39ff6a;font-size:12px;line-height:1.45;text-shadow:0 0 6px rgba(0,255,90,.7);background:rgba(0,12,0,.35);padding:8px 10px;border-left:2px solid #39ff6a;white-space:pre-wrap;}
#${ID_RAIZ} .peg-term .cur{background:#39ff6a;color:#000;}
@keyframes pegFlicker{0%,100%{opacity:1}7%{opacity:.8}9%{opacity:1}42%{opacity:.92}44%{opacity:1}}
#${ID_RAIZ}.peg-hack{animation:pegFlicker 4s infinite steps(60);}
@keyframes pegGlitch{0%{transform:translate(0,0) skewX(0)}20%{transform:translate(-5px,2px) skewX(-3deg);filter:hue-rotate(40deg)}45%{transform:translate(4px,-3px) skewX(2deg);filter:contrast(1.4) saturate(1.5)}70%{transform:translate(-3px,1px);filter:invert(.04)}100%{transform:translate(0,0) skewX(0);filter:none}}
body.peg-glitch{animation:pegGlitch .3s steps(3) 2;}
#${ID_RAIZ} .peg-sair{position:absolute;right:12px;bottom:12px;pointer-events:auto;cursor:pointer;width:10px;height:10px;border-radius:50%;border:1px solid rgba(255,255,255,.5);background:rgba(10,12,16,.72);color:#fff;font-size:8px;line-height:1;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 10px rgba(0,0,0,.4);transition:transform .12s ease,background .12s ease;}
/* área de clique invisível bem maior que o X, pra continuar fácil de acertar mesmo pequeno */
#${ID_RAIZ} .peg-sair::before{content:"";position:absolute;inset:-12px;border-radius:50%;}
#${ID_RAIZ} .peg-sair:hover{transform:scale(1.3);background:rgba(30,34,42,.92);}
#${ID_RAIZ}.peg-preto{background:#000;}
#${ID_RAIZ}.peg-preto .peg-sair{border-color:rgba(255,255,255,.9);background:rgba(34,38,46,.95);box-shadow:0 0 14px rgba(255,255,255,.4);animation:pegSairPulsa 1.5s ease-in-out infinite;}
@keyframes pegSairPulsa{0%,100%{box-shadow:0 0 10px rgba(255,255,255,.3);transform:scale(1)}50%{box-shadow:0 0 24px rgba(255,255,255,.6);transform:scale(1.08)}}
@keyframes pegTremor{0%{transform:translate(0,0)}20%{transform:translate(-5px,3px)}40%{transform:translate(5px,-3px)}60%{transform:translate(-4px,-4px)}80%{transform:translate(4px,3px)}100%{transform:translate(0,0)}}
body.peg-tremor{animation:pegTremor .26s linear infinite;}
`;

function garantirEstilo() {
  if (document.getElementById(ID_ESTILO)) return;
  const style = document.createElement("style");
  style.id = ID_ESTILO;
  style.textContent = CSS;
  document.head.appendChild(style);
}

function botaoSair(raiz) {
  const x = document.createElement("button");
  x.className = "peg-sair";
  x.type = "button";
  x.setAttribute("aria-label", "Fechar");
  x.title = "Fechar";
  x.textContent = "✕";
  x.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    pararEfeitoPegadinha();
  });
  raiz.appendChild(x);
}

// ---- Efeito "hackeado": chuva de código (matrix) + scanlines + glitch + banner + terminal. Puro enfeite. ----
function montarHack(raiz) {
  raiz.classList.add("peg-hack");
  raiz.innerHTML =
    '<canvas></canvas>' +
    '<div class="peg-scan"></div><div class="peg-vinheta"></div>' +
    '<div class="peg-banner">⚠ SYSTEM COMPROMISED · REMOTE SESSION HIJACKED · TRACKING IP · ⚠</div>' +
    '<div class="peg-term"></div>';

  const timers = [];
  const t = (id) => { timers.push(id); return id; };

  const canvas = raiz.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const letras = "アカサタナ0123456789ABCDEF<>*/#@$%&ACESSANET".split("");
  const fonte = 14;
  let pingos = [];
  const dimensionar = () => {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    const colunas = Math.max(1, Math.floor(canvas.width / fonte));
    pingos = [];
    for (let i = 0; i < colunas; i++) pingos[i] = (Math.random() * canvas.height) / fonte;
  };
  dimensionar();
  window.addEventListener("resize", dimensionar);
  if (ctx) {
    const desenhar = () => {
      ctx.fillStyle = "rgba(0,8,0,.09)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = fonte + "px 'Courier New',monospace";
      for (let i = 0; i < pingos.length; i++) {
        ctx.fillStyle = Math.random() < 0.02 ? "#eafff0" : "#39ff6a";
        ctx.fillText(letras[Math.floor(Math.random() * letras.length)], i * fonte, pingos[i] * fonte);
        if (pingos[i] * fonte > canvas.height && Math.random() > 0.975) pingos[i] = 0;
        pingos[i]++;
      }
    };
    t(window.setInterval(desenhar, 55));
  }

  const term = raiz.querySelector(".peg-term");
  const linhas = [
    "> connecting to acessa-workspace ...",
    "> session token captured ... OK",
    "> bypassing login ... OK",
    "> escalating privileges ... root",
    "> access granted :: target acquired",
  ];
  let li = 0, ci = 0, buffer = "";
  const passo = () => {
    if (li >= linhas.length) { term.innerHTML = buffer.replace(/\n$/, "") + '<span class="cur">&nbsp;</span>'; return; }
    const linha = linhas[li];
    if (ci <= linha.length) {
      term.innerHTML = buffer + linha.slice(0, ci) + '<span class="cur">&nbsp;</span>';
      ci++; t(window.setTimeout(passo, 34 + Math.random() * 40));
    } else { buffer += linha + "\n"; li++; ci = 0; t(window.setTimeout(passo, 430)); }
  };
  passo();

  t(window.setInterval(() => {
    if (Math.random() < 0.6) {
      document.body.classList.add("peg-glitch");
      t(window.setTimeout(() => document.body.classList.remove("peg-glitch"), 340));
    }
  }, 2100));

  return () => {
    timers.forEach((id) => { window.clearTimeout(id); window.clearInterval(id); });
    window.removeEventListener("resize", dimensionar);
    document.body.classList.remove("peg-glitch");
  };
}

// ---- Confetti: chuva de papel picado colorido. ----
function montarConfetti(raiz) {
  raiz.innerHTML = '<canvas></canvas>';
  const canvas = raiz.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const cores = ["#ff5a5f", "#ffd166", "#06d6a0", "#4d96ff", "#c77dff", "#ff8fab"];
  let pecas = [];
  let raf = 0;
  const criar = (espalhar) => ({
    x: Math.random() * (canvas.width || window.innerWidth),
    y: espalhar ? Math.random() * (canvas.height || window.innerHeight) : -20,
    r: 4 + Math.random() * 6,
    cor: cores[Math.floor(Math.random() * cores.length)],
    vel: 1.5 + Math.random() * 3,
    giro: (Math.random() - 0.5) * 0.3,
    ang: Math.random() * Math.PI,
    drift: (Math.random() - 0.5) * 1.5,
  });
  const dimensionar = () => {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    const qtd = Math.max(80, Math.floor(canvas.width / 7));
    pecas = Array.from({ length: qtd }, () => criar(true));
  };
  dimensionar();
  window.addEventListener("resize", dimensionar);
  if (ctx) {
    const desenhar = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of pecas) {
        p.y += p.vel; p.x += p.drift; p.ang += p.giro;
        if (p.y > canvas.height + 20) Object.assign(p, criar(false));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.ang);
        ctx.fillStyle = p.cor;
        ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * 0.6);
        ctx.restore();
      }
      raf = window.requestAnimationFrame(desenhar);
    };
    raf = window.requestAnimationFrame(desenhar);
  }
  return () => {
    window.cancelAnimationFrame(raf);
    window.removeEventListener("resize", dimensionar);
  };
}

// ---- Tela preta: toda preta, mas com o X do canto brilhando (saída sempre visível). ----
function montarPreto(raiz) {
  raiz.classList.add("peg-preto");
  return () => { raiz.classList.remove("peg-preto"); };
}

// ---- Tela tremendo: a janela balança de leve. Overlay transparente só segura o X. ----
function montarTremor(raiz) {
  raiz.style.background = "transparent";
  document.body.classList.add("peg-tremor");
  return () => { document.body.classList.remove("peg-tremor"); };
}

// ---- Chuva de emoji. ----
function montarEmoji(raiz) {
  raiz.innerHTML = '<canvas></canvas>';
  const canvas = raiz.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const emojis = ["😂", "🎉", "👻", "💀", "🤡", "🙃", "🔥", "💩", "👽", "🥳", "😹", "🤪"];
  let pecas = [];
  let raf = 0;
  const criar = (espalhar) => ({
    x: Math.random() * (canvas.width || window.innerWidth),
    y: espalhar ? Math.random() * (canvas.height || window.innerHeight) : -40,
    tam: 22 + Math.random() * 26,
    glifo: emojis[Math.floor(Math.random() * emojis.length)],
    vel: 1.2 + Math.random() * 2.6,
    drift: (Math.random() - 0.5) * 1.4,
    ang: Math.random() * Math.PI,
    giro: (Math.random() - 0.5) * 0.12,
  });
  const dimensionar = () => {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    const qtd = Math.max(26, Math.floor(canvas.width / 26));
    pecas = Array.from({ length: qtd }, () => criar(true));
  };
  dimensionar();
  window.addEventListener("resize", dimensionar);
  if (ctx) {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const desenhar = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of pecas) {
        p.y += p.vel; p.x += p.drift; p.ang += p.giro;
        if (p.y > canvas.height + 40) Object.assign(p, criar(false));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.ang);
        ctx.font = `${p.tam}px serif`;
        ctx.fillText(p.glifo, 0, 0);
        ctx.restore();
      }
      raf = window.requestAnimationFrame(desenhar);
    };
    raf = window.requestAnimationFrame(desenhar);
  }
  return () => {
    window.cancelAnimationFrame(raf);
    window.removeEventListener("resize", dimensionar);
  };
}

const CONSTRUTORES = {
  hack: montarHack,
  confetti: montarConfetti,
  preto: montarPreto,
  tremor: montarTremor,
  emoji: montarEmoji,
};

export const EFEITOS_PEGADINHA = Object.keys(CONSTRUTORES);

/** Mostra o efeito na tela. Se já houver um, troca pelo novo. */
export function tocarEfeitoPegadinha(efeito) {
  pararEfeitoPegadinha();
  garantirEstilo();

  const raiz = document.createElement("div");
  raiz.id = ID_RAIZ;
  raiz.setAttribute("aria-hidden", "true");
  document.body.appendChild(raiz);

  const montar = CONSTRUTORES[efeito] || montarHack;
  const desmontar = montar(raiz);
  botaoSair(raiz);

  limpezaAtual = () => {
    try { desmontar(); } catch (e) { /* ignore */ }
    try { raiz.remove(); } catch (e) { /* ignore */ }
  };
}

/** Encerra o efeito (pelo X da pessoa ou pelo "Parar" de quem enviou). */
export function pararEfeitoPegadinha() {
  const limpar = limpezaAtual;
  limpezaAtual = null;
  if (limpar) { try { limpar(); } catch (e) { /* ignore */ } }
  const el = document.getElementById(ID_RAIZ);
  if (el) el.remove();
}
