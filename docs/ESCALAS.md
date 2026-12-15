# Escalas (aba "Escalas" da Agenda)

Quem trabalha e quem folga: NOC (cada um com seu horário) e técnicos de rua. Escala 5x2 gerada pelo Workspace; o servidor só guarda e confere permissões.

**Situação em 15/12/2026:** ligado só no ambiente de testes (chat :8601, banco :3307). Produção desligada, banco de produção intocado, sem changelog.

| Parte | Arquivo |
|---|---|
| Rotas `/api/escalas` | `backend/src/Routes/escalasRoutes.js` |
| Validação (puro) | `backend/src/services/escalasLogica.js` |
| Tabelas | `backend/migrations/20261215_create_escalas.sql` (desfazer: `migrations/down/`) |
| Motor (gerar, conferir, sugerir) e tela | Workspace: `src/modules/agenda/escalas/` |

- Chave `WORKSCAPE_ESCALAS_ENABLED` (padrão desligada): desligada, toda rota responde 404 e a aba não aparece. O servidor nunca cria tabela sozinho.
- Todos da empresa veem. **Por enquanto todos editam** (modo "todos", padrão). O administrador pode, no botão "Permissões" da aba, trocar para "só as pessoas escolhidas" (admin sempre edita; ids também podem vir de `WORKSCAPE_ESCALAS_EDITORES`). As permissões ficam dentro de `escala_regras.config` (campo `edicao`).
- **Horas extras:** tabela `escala_extras` (migração `20261215b`), por pessoa e dia, destino "pagar" ou "banco de horas", com motivo e quem lançou; apagar guarda quem apagou. Folga do tipo `banco` abate uma jornada (`jornadaMin`, 8 h por padrão) do saldo do banco de horas.
- Regras (dias de trabalho por semana, máximo de dias seguidos, mínimo por dia e janela do NOC) ficam em `escala_regras`, editáveis na tela. Os limites legais do 5x2 devem ser confirmados pelo dono com contabilidade/jurídico.
- Ativar na produção (só com OK do dono): backup do banco, aplicar a migração, ligar a chave em `ecosystem.config.cjs`, `pm2 restart ecosystem.config.cjs --only chat-interno --update-env`, publicar o Workspace.
