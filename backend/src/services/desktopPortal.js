// Portal de desktop: quem abrir o chat interno pelo NAVEGADOR de um COMPUTADOR vê só uma tela
// pedindo para baixar o Acessa Workspace. No CELULAR/tablet o chat web funciona normalmente, e o
// APP Workspace (Electron) não é afetado — ele usa este servidor só como backend (API + socket.io),
// nunca carrega esta página.
//
// Para desligar: CHAT_DESKTOP_SOMENTE_DOWNLOAD=false (pm2 restart chat-interno --update-env).

// Desligado por padrão (chat web normal no desktop). Para voltar a mostrar só a tela de baixar:
// CHAT_DESKTOP_SOMENTE_DOWNLOAD=true + pm2 restart chat-interno --update-env.
const ATIVO = (process.env.CHAT_DESKTOP_SOMENTE_DOWNLOAD ?? 'false').toLowerCase() === 'true';

// Celular/tablet: segue para o chat normal.
const MOVEL = /(Android|webOS|iPhone|iPad|iPod|BlackBerry|BB10|IEMobile|Opera Mini|Mobile|Windows Phone|Silk|Kindle)/i;

// Caminhos que nunca são página: API, socket, arquivos e o próprio download.
const ISENTOS = ['/api', '/socket.io', '/uploads', '/app-download', '/sounds', '/email-signatures'];

const PAGINA = `<!doctype html>
<html lang="pt-br">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Acessa Workspace</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(1200px 800px at 50% -10%, #16304a 0%, #0b1622 60%, #070d16 100%);
    color: #eaf2fb; padding: 24px;
  }
  .card {
    width: 100%; max-width: 560px; background: rgba(18, 30, 46, .72);
    border: 1px solid rgba(120, 170, 230, .18); border-radius: 20px; padding: 40px 36px;
    box-shadow: 0 30px 80px rgba(0,0,0,.45); text-align: center; backdrop-filter: blur(6px);
  }
  .logo { width: 72px; height: 72px; margin: 0 auto 20px; border-radius: 18px;
    background: linear-gradient(135deg, #2f80ed, #1cb5e0); display: flex; align-items: center; justify-content: center;
    font-size: 34px; }
  h1 { font-size: 24px; margin: 0 0 10px; }
  p { color: #aebfd3; line-height: 1.55; margin: 0 0 14px; font-size: 15px; }
  .btn {
    display: inline-block; margin-top: 14px; padding: 15px 30px; border-radius: 12px;
    background: linear-gradient(135deg, #2f80ed, #1cb5e0); color: #fff; font-weight: 700;
    text-decoration: none; font-size: 16px; box-shadow: 0 12px 30px rgba(47,128,237,.35);
    transition: transform .12s ease, box-shadow .12s ease;
  }
  .btn:hover { transform: translateY(-2px); box-shadow: 0 16px 40px rgba(47,128,237,.45); }
  .meta { margin-top: 16px; font-size: 13px; color: #7d90a8; }
  .ja { margin-top: 26px; font-size: 13px; color: #8aa0ba; }
  .ja b { color: #cfe0f3; }
</style>
</head>
<body>
  <div class="card">
    <div class="logo">💬</div>
    <h1>Use o Acessa Workspace no computador</h1>
    <p>No computador, o chat interno fica dentro do aplicativo <b>Acessa Workspace</b> — com telefone, suporte remoto, agenda e tudo mais num só lugar.</p>
    <p>A versão web do chat continua disponível pelo <b>celular</b>.</p>
    <a class="btn" href="/app-download/AcessaWorkspace-Setup.exe">⬇ Baixar o Acessa Workspace</a>
    <div class="meta" id="meta"></div>
    <div class="ja">Já instalou? Abra o <b>Acessa Workspace</b> no computador.</div>
  </div>
  <script>
    fetch('/app-download/versao').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (d && d.versao) {
        document.getElementById('meta').textContent =
          'Versão ' + d.versao + (d.tamanhoMb ? ' • ' + d.tamanhoMb + ' MB' : '') + ' • Windows';
      }
    }).catch(function () {});
  </script>
</body>
</html>`;

export function registrarPortalDesktop(app) {
    if (!ATIVO) return;
    app.use((req, res, next) => {
        if (req.method !== 'GET') return next();
        const accept = req.headers.accept || '';
        if (!accept.includes('text/html')) return next(); // só navegação de página (não JS/img/XHR)
        const p = req.path || '';
        if (ISENTOS.some((base) => p === base || p.startsWith(base + '/'))) return next();
        const ua = req.headers['user-agent'] || '';
        if (/Electron/i.test(ua)) return next();  // app Workspace: nunca bloqueia
        if (MOVEL.test(ua)) return next();         // celular/tablet: chat web normal
        res.set('Cache-Control', 'no-store');
        res.status(200).type('html').send(PAGINA); // desktop: só a tela de baixar
    });
}
