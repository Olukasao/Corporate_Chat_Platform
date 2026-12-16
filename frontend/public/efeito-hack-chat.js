/*
 * efeito-hack-chat.js — efeito visual de "chat interno hackeado", só para quem for o alvo.
 * Espelha o efeito-hack.js da Agenda (chuva de código, scanlines, glitch, banner "SYSTEM
 * COMPROMISED", terminal verde) e ACRESCENTA a "tomada de controle": a tela navega sozinha
 * por várias páginas da SPA, como se um invasor estivesse clicando.
 *
 * É PURA APARÊNCIA + navegação: não embaralha dado, não envia nada, só rota por páginas de
 * leitura. O overlay é pointer-events:none (a pessoa continua conseguindo clicar por baixo).
 *
 * ALVO: id do Chat Interno em IDS_ALVO (34 = Carlinhos). O id vem do próprio JWT salvo em
 * localStorage("token"); nada é perguntado ao servidor.
 * TESTE (Lucas): abrir com ?efeitohack=1 na URL, ou localStorage.setItem("efeitoHackChat","1").
 * DESARMAR na marra (na máquina do alvo): apertar ESC 3x seguidas -> para e recarrega limpo.
 * DESLIGAR p/ todos: ATIVO=false aqui embaixo (e rebuild do front) OU esvaziar IDS_ALVO.
 */
(function () {
  "use strict";

  var ATIVO = true;              // chave mestra
  var IDS_ALVO = [34];           // Carlinhos
  var ASSINATURA = "ANONYMOUS";
  var DURACAO_CONTROLE_MS = 75000; // depois disso para de navegar sozinho (visual continua)
  var INTERVALO_NAV_MS = 2600;     // troca de página a cada ~2,6s

  // Rotas SÓ de leitura (nada de /admin nem de ações destrutivas).
  var ROTAS = [
    "/chat", "/wiki", "/cursos", "/busca-global", "/changelog", "/notas-rapidas",
    "/avisos-internos", "/falhas-gerais", "/textos-atendimento", "/boas-praticas-atendimento",
    "/boas-praticas-duvidas", "/plantao-domingo", "/diagnostico-conexao-cliente",
    "/monitoramento-total", "/imagens", "/vendas", "/solicitacoes", "/teste-conectividade-sites"
  ];

  if (window.__efeitoHackChat) return;
  window.__efeitoHackChat = true;

  function lerTeste() {
    try {
      if (/[?&]efeitohack=1/.test(location.search)) localStorage.setItem("efeitoHackChat", "1");
      return localStorage.getItem("efeitoHackChat") === "1";
    } catch (e) { return false; }
  }

  function idDoToken() {
    try {
      var t = localStorage.getItem("token");
      if (!t || t.split(".").length < 2) return null;
      var p = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      return Number(p && p.id);
    } catch (e) { return null; }
  }

  function deveLigar() {
    if (!ATIVO) return false;
    if (lerTeste()) return true;
    var id = idDoToken();
    return Number.isInteger(id) && IDS_ALVO.indexOf(id) !== -1;
  }

  function injetarEstilo() {
    if (document.getElementById("efeito-hack-chat-style")) return;
    var st = document.createElement("style");
    st.id = "efeito-hack-chat-style";
    st.textContent = [
      "#efeito-hack-root{position:fixed;inset:0;z-index:2147483600;pointer-events:none;overflow:hidden;font-family:'Courier New',monospace;}",
      "#efeito-hack-canvas{position:absolute;inset:0;width:100%;height:100%;opacity:.33;}",
      "#efeito-hack-tear{position:absolute;inset:0;mix-blend-mode:screen;opacity:.5;background:repeating-linear-gradient(0deg,rgba(255,0,212,.0) 0,rgba(255,0,212,.0) 22px,rgba(255,0,212,.22) 23px,rgba(0,234,255,.22) 25px,rgba(255,0,212,.0) 27px);background-size:100% 120px;animation:efeitoHackTear 1.3s steps(8) infinite;}",
      "@keyframes efeitoHackTear{0%{background-position:0 0;opacity:.2}30%{opacity:.6}50%{background-position:0 -260px;opacity:.35}70%{opacity:.7}100%{background-position:0 90px;opacity:.25}}",
      "#efeito-hack-flash{position:absolute;inset:0;background:rgba(57,255,106,.08);mix-blend-mode:screen;animation:efeitoHackFlash 2.7s steps(1) infinite;}",
      "@keyframes efeitoHackFlash{0%,100%{opacity:0}48%{opacity:0}50%{opacity:1;background:rgba(0,234,255,.12)}52%{opacity:0}83%{opacity:0}85%{opacity:1;background:rgba(255,0,60,.12)}87%{opacity:0}}",
      "#efeito-hack-scan{position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(0,0,0,.28) 0,rgba(0,0,0,.28) 1px,transparent 2px,transparent 3px);mix-blend-mode:multiply;}",
      "#efeito-hack-vinheta{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 52%,rgba(0,20,0,.55) 100%);}",
      "#efeito-hack-banner{position:absolute;top:0;left:0;right:0;padding:7px 14px;background:rgba(120,0,0,.82);color:#ff4141;font-weight:700;letter-spacing:2px;font-size:13px;text-transform:uppercase;text-shadow:0 0 8px #ff0000;box-shadow:0 0 22px rgba(255,0,0,.6);border-bottom:1px solid rgba(255,80,80,.6);white-space:nowrap;overflow:hidden;}",
      "#efeito-hack-term{position:absolute;left:12px;bottom:12px;max-width:min(92vw,620px);color:#39ff6a;font-size:12px;line-height:1.45;text-shadow:0 0 6px rgba(0,255,90,.7);background:rgba(0,12,0,.35);padding:8px 10px;border-left:2px solid #39ff6a;white-space:pre-wrap;}",
      "#efeito-hack-term .cur{background:#39ff6a;color:#000;}",
      "#efeito-hack-rota{position:absolute;right:12px;bottom:12px;max-width:min(92vw,520px);color:#ff4141;font-family:'Courier New',monospace;font-size:12px;letter-spacing:1px;text-align:right;text-shadow:0 0 8px rgba(255,0,0,.7);background:rgba(20,0,0,.4);padding:6px 9px;border-right:2px solid #ff4141;word-break:break-all;}",
      "#efeito-hack-rota b{color:#ff8a8a;}",
      "#efeito-hack-assinatura{position:absolute;top:44%;left:0;right:0;transform:translateY(-50%);text-align:center;color:#ff2b2b;text-shadow:0 0 18px rgba(255,0,0,.85),2px 0 #00eaff,-2px 0 #ff00d4;}",
      "#efeito-hack-assinatura .peq{display:block;font-size:clamp(13px,2.6vw,22px);letter-spacing:6px;color:#eafff0;text-shadow:0 0 8px rgba(0,255,90,.7);margin-bottom:6px;}",
      "#efeito-hack-assinatura .big{display:block;font-size:clamp(34px,9vw,96px);font-weight:900;letter-spacing:4px;line-height:1;}",
      "#efeito-hack-assinatura .leak{display:block;margin-top:14px;font-size:clamp(12px,2.4vw,20px);letter-spacing:3px;color:#ff6a6a;text-shadow:0 0 10px rgba(255,0,0,.7);}",
      "@keyframes efeitoHackAssina{0%,100%{transform:translateY(-50%) translate(0,0)}50%{transform:translateY(-50%) translate(2px,-1px)}}",
      "#efeito-hack-assinatura{animation:efeitoHackAssina .5s steps(2) infinite;}",
      "@keyframes efeitoHackFlicker{0%,100%{opacity:1}7%{opacity:.78}9%{opacity:1}42%{opacity:.9}44%{opacity:1}}",
      "#efeito-hack-root{animation:efeitoHackFlicker 4s infinite steps(60);}",
      "@keyframes efeitoHackGlitch{0%{transform:translate(0,0) skewX(0)}15%{transform:translate(-6px,2px) skewX(-3deg);filter:hue-rotate(40deg)}30%{transform:translate(5px,-3px) skewX(2deg)}45%{transform:translate(-3px,1px);filter:contrast(1.5) saturate(1.6)}60%{transform:translate(4px,2px) skewX(3deg)}75%{transform:translate(-2px,-2px);filter:invert(.05)}100%{transform:translate(0,0) skewX(0);filter:none}}",
      "body.efeito-hack-glitch{animation:efeitoHackGlitch .3s steps(3) 2;}",
      "@keyframes efeitoHackSurto{0%{transform:translate(0,0) skewX(0) scale(1)}10%{transform:translate(-14px,6px) skewX(-7deg) scale(1.015);filter:hue-rotate(120deg) invert(.08)}25%{transform:translate(12px,-8px) skewX(6deg);filter:contrast(2) saturate(2)}40%{transform:translate(-9px,4px) skewX(-4deg);filter:invert(.12) hue-rotate(-60deg)}55%{transform:translate(10px,7px) skewX(5deg);filter:contrast(1.8)}70%{transform:translate(-6px,-5px) skewX(-3deg);filter:hue-rotate(200deg)}85%{transform:translate(4px,3px) skewX(2deg)}100%{transform:translate(0,0) skewX(0) scale(1);filter:none}}",
      "body.efeito-hack-surto{animation:efeitoHackSurto .32s steps(3) 1;}"
    ].join("\n");
    document.head.appendChild(st);
  }

  function iniciarChuva(canvas) {
    var ctx = canvas.getContext("2d");
    var letras = "アカサタナ0123456789ABCDEF<>*/#@$%&ACESSANET".split("");
    var fonte = 14, colunas = 0, pingos = [];
    function dimensionar() {
      canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight;
      colunas = Math.floor(canvas.width / fonte);
      pingos = []; for (var i = 0; i < colunas; i++) pingos[i] = Math.random() * canvas.height / fonte;
    }
    dimensionar();
    window.addEventListener("resize", dimensionar);
    function desenhar() {
      ctx.fillStyle = "rgba(0,8,0,.08)"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = fonte + "px 'Courier New',monospace";
      for (var i = 0; i < pingos.length; i++) {
        var txt = letras[Math.floor(Math.random() * letras.length)];
        var x = i * fonte, y = pingos[i] * fonte;
        ctx.fillStyle = Math.random() < 0.02 ? "#eafff0" : "#39ff6a";
        ctx.fillText(txt, x, y);
        if (y > canvas.height && Math.random() > 0.975) pingos[i] = 0;
        pingos[i]++;
      }
    }
    return setInterval(desenhar, 55);
  }

  function iniciarTerminal(el) {
    var linhas = [
      "> connecting to chat-interno.acessanet ...",
      "> session token captured ... OK",
      "> bypassing login ... OK",
      "> escalating privileges ... root",
      "> taking control of the session ...",
      "> navigating target workstation ...",
      "> access granted :: target acquired",
      "> signed: " + ASSINATURA
    ];
    var li = 0, ci = 0, buffer = "";
    function passo() {
      if (li >= linhas.length) {
        el.innerHTML = buffer.replace(/\n$/, "") + '<span class="cur">&nbsp;</span>';
        return;
      }
      var linha = linhas[li];
      if (ci <= linha.length) {
        el.innerHTML = buffer + linha.slice(0, ci) + '<span class="cur">&nbsp;</span>';
        ci++;
        setTimeout(passo, 34 + Math.random() * 40);
      } else {
        buffer += linha + "\n"; li++; ci = 0;
        setTimeout(passo, 430);
      }
    }
    passo();
  }

  // Navega a SPA (react-router v6) sem recarregar: pushState + popstate.
  function irPara(path) {
    try {
      history.pushState({}, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } catch (e) {}
  }

  function iniciarNavegacaoAutomatica(rotaEl) {
    var ordem = ROTAS.slice().sort(function () { return Math.random() - 0.5; });
    var i = 0;
    var timer = setInterval(function () {
      if (i >= ordem.length) { ordem.sort(function () { return Math.random() - 0.5; }); i = 0; }
      var destino = ordem[i++];
      irPara(destino);
      if (rotaEl) rotaEl.innerHTML = "REMOTE CONTROL //<br><b>" + destino + "</b>";
      // sacode a tela a cada "clique"
      document.body.classList.add("efeito-hack-surto");
      setTimeout(function () { document.body.classList.remove("efeito-hack-surto"); }, 320);
    }, INTERVALO_NAV_MS);
    setTimeout(function () { clearInterval(timer); if (rotaEl) rotaEl.innerHTML = "REMOTE CONTROL //<br><b>idle</b>"; }, DURACAO_CONTROLE_MS);
    return timer;
  }

  function armarEscapeDeEmergencia() {
    var cliques = 0, ultimo = 0;
    window.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var agora = Date.now();
      cliques = (agora - ultimo < 800) ? cliques + 1 : 1;
      ultimo = agora;
      if (cliques >= 3) {
        try { localStorage.removeItem("efeitoHackChat"); } catch (_) {}
        location.href = "/chat";
      }
    }, true);
  }

  function iniciarEfeito() {
    injetarEstilo();
    var root = document.createElement("div");
    root.id = "efeito-hack-root";
    root.setAttribute("aria-hidden", "true");

    var canvas = document.createElement("canvas"); canvas.id = "efeito-hack-canvas";
    var scan = document.createElement("div"); scan.id = "efeito-hack-scan";
    var tear = document.createElement("div"); tear.id = "efeito-hack-tear";
    var flash = document.createElement("div"); flash.id = "efeito-hack-flash";
    var vinheta = document.createElement("div"); vinheta.id = "efeito-hack-vinheta";
    var banner = document.createElement("div"); banner.id = "efeito-hack-banner";
    banner.textContent = "⚠ SYSTEM COMPROMISED · REMOTE SESSION HIJACKED · TRACKING IP · ⚠";
    var term = document.createElement("div"); term.id = "efeito-hack-term";
    var rota = document.createElement("div"); rota.id = "efeito-hack-rota";
    rota.innerHTML = "REMOTE CONTROL //<br><b>...</b>";
    var assinatura = document.createElement("div"); assinatura.id = "efeito-hack-assinatura";
    assinatura.innerHTML = '<span class="peq">HACKED BY</span><span class="big"></span><span class="leak">⚠ SESSION HIJACKED ⚠</span>';
    assinatura.querySelector(".big").textContent = ASSINATURA;

    root.appendChild(canvas); root.appendChild(scan); root.appendChild(tear);
    root.appendChild(flash); root.appendChild(vinheta); root.appendChild(assinatura);
    root.appendChild(banner); root.appendChild(term); root.appendChild(rota);
    document.body.appendChild(root);

    iniciarChuva(canvas);
    iniciarTerminal(term);
    armarEscapeDeEmergencia();

    // começa a "tomada de controle" depois do terminal digitar um pouco
    setTimeout(function () { iniciarNavegacaoAutomatica(rota); }, 4200);

    // glitch ambiente constante
    setInterval(function () {
      if (Math.random() < 0.65) {
        document.body.classList.add("efeito-hack-glitch");
        setTimeout(function () { document.body.classList.remove("efeito-hack-glitch"); }, 340);
      }
    }, 2100);
  }

  var ligado = false;
  function tentar() {
    if (ligado) return true;
    if (deveLigar()) { ligado = true; iniciarEfeito(); return true; }
    return false;
  }

  function iniciar() {
    tentar();
    // o login pode acontecer depois do carregamento: reconfere algumas vezes
    var n = 0;
    var t = setInterval(function () { if (tentar() || ++n > 12) clearInterval(t); }, 4000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
