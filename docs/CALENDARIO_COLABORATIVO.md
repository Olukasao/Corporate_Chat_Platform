# Workscape Pulse | Calendário colaborativo (aba "Calendário" da Agenda)

Calendário compartilhado onde cada pessoa escreve anotações num dia operacional. Fica na Agenda de Técnicos do Workspace, ao lado de "Coordenador de Rota" e "Mapa de Chamados". Também aparece como a faixa "Notas do dia" na Agenda Manutenção e na Agenda Instalação.

**Situação em 10/12/2026:** ligado só no ambiente de testes (chat :8601, banco :3307). A produção continua desligada e o banco de produção não foi alterado.

## Onde está o código

| Parte | Arquivo |
|---|---|
| Rotas (`/api/calendario-colaborativo`), socket e lembretes | `backend/src/Routes/calendarioRoutes.js` |
| Regras puras (datas, texto, checklist, menções, moderação) | `backend/src/services/calendarioLogica.js` |
| Tabelas | `backend/migrations/20261210_create_calendario_colaborativo.sql` e `20261210b_calendario_editado_por.sql` |
| Desfazer tabelas | `backend/migrations/down/*.down.sql` |
| Testes | `backend/test/calendarioLogica.test.js`, `backend/test/calendario.integration.test.js` |
| Tela (Workspace) | `src/modules/agenda/CalendarioColaborativo.tsx`, `src/modules/agenda/calendario/*`, `src/styles/calendario.css` |

## A chave `WORKSCAPE_PULSE_CALENDAR_ENABLED`

- O padrão é desligada. Só o valor `true` liga a chave.
- Ela é lida a cada requisição e a cada evento de socket.
- **Com a chave desligada:**
  - todas as rotas respondem 404, até para quem tem login;
  - os eventos de socket do calendário são ignorados;
  - o verificador de lembretes não inicia;
  - nenhuma consulta é feita no banco.
- No Workspace, a aba e a faixa "Notas do dia" só aparecem quando `/status` responde. Com 404, elas não aparecem.
- O servidor **nunca** cria tabela sozinho: as tabelas vêm só da migração aplicada à mão. Se a chave estiver ligada sem as tabelas, as rotas respondem 503.

## Regras de acesso

| Ação | Quem pode |
|---|---|
| Ler, comentar, marcar "Ciente", marcar item de checklist, copiar para outro dia | Qualquer pessoa da mesma empresa |
| Editar o texto | Só o autor (nem admin edita o texto de outra pessoa) |
| Excluir, fixar, mover | O autor, ou a moderação: perfil `admin`, setor com "coordena" no nome ou IDs em `WORKSCAPE_PULSE_MODERADORES` (ex.: `12,40`) |
| Anexar arquivo | Só o autor da anotação |

- **Outra empresa:** sempre 404, nunca 403.
- **Exclusão lógica:** a linha continua no banco. No dia aparece "Anotação de X apagada por Y às HH:MM", sem o texto. O mesmo vale para comentários.
- **Edição:**
  - mostra "Editada por X às HH:MM";
  - a versão anterior fica em `calendario_edicoes`, visível em "Ver versões anteriores";
  - quem salva com uma versão velha recebe 409 e escolhe entre usar a atual ou salvar por cima.
- **Auditoria:** criação, edição, exclusão, moderação, fixar, copiar e mover vão para `audit_logs` (tipo `agenda`).
- **Texto:**
  - é guardado como texto com marcações leves e desenhado como elementos React, sem HTML;
  - links só com `http(s)`;
  - limites: 8.000 caracteres por anotação e 2.000 por comentário.
- **Anexos:**
  - formatos: PNG, JPG, WEBP, GIF e PDF; o conteúdo é conferido pelos bytes iniciais;
  - até 10 MB cada e 5 por anotação;
  - ficam fora da pasta pública (`uploads/calendario`) e abrem por link assinado que vale 1 hora.
- **Limites de uso por pessoa:**
  - 60 escritas por minuto (`WORKSCAPE_PULSE_LIMITE_MINUTO`);
  - 40 buscas por minuto;
  - 30 anexos por hora.
- **Tempo real:** só metadados (data e id) vão para a sala da empresa. O conteúdo é buscado pela API, que confere o acesso.

## Como ativar na produção (só com autorização expressa do dono)

1. **Backup:**
   ```sh
   mysqldump chat_interno > backup-antes-calendario.sql
   ```
2. **Aplicar as duas migrações no banco de produção, nesta ordem:**
   ```sh
   mysql chat_interno < backend/migrations/20261210_create_calendario_colaborativo.sql
   mysql chat_interno < backend/migrations/20261210b_calendario_editado_por.sql
   ```
3. **Ligar a chave** no ambiente do pm2 `chat-interno`: `WORKSCAPE_PULSE_CALENDAR_ENABLED=true`. Opcional: `WORKSCAPE_PULSE_MODERADORES`.
4. **Reiniciar o chat:**
   ```sh
   pm2 restart chat-interno --update-env
   ```
5. **Publicar a versão do Workspace** que tem a aba. Versões antigas do app ignoram o recurso.

## Como desligar (reversão rápida, sem perder dados)

1. **Desligar a chave:** tirar `WORKSCAPE_PULSE_CALENDAR_ENABLED` do ambiente, ou pôr `false`.
2. **Reiniciar o chat:**
   ```sh
   pm2 restart chat-interno --update-env
   ```
   A aba some do Workspace em até 5 minutos, ou ao reabrir o app. Os dados ficam guardados.

## Como remover de vez

Depois de desligar:

1. **Opcional, guardar os dados antes de apagar:**
   ```sh
   mysqldump chat_interno calendario_notas calendario_edicoes calendario_comentarios calendario_ciencias calendario_checks calendario_anexos calendario_rascunhos > calendario-backup.sql
   ```
2. **Desfazer as migrações, nesta ordem:**
   ```sh
   mysql chat_interno < backend/migrations/down/20261210b_calendario_editado_por.down.sql
   mysql chat_interno < backend/migrations/down/20261210_create_calendario_colaborativo.down.sql
   ```
3. **Apagar os anexos:** `uploads/calendario/`.
4. **Reverter os commits** do recurso no chat e no Workspace.

## Testes

```sh
cd backend
node --test test/calendarioLogica.test.js
CALENDARIO_TEST_DB=127.0.0.1:3307 node --test test/calendario.integration.test.js   # cria e apaga o banco calendario_test
```

## Limitações conhecidas

- **Avisos:** menção, comentário e lembrete chegam como notificação do Windows enquanto o Workspace está aberto. Não há push nem e-mail. Quem está com o app fechado vê a anotação ao abrir o dia.
- **Lembretes:**
  - são verificados a cada minuto, só no processo com a chave ligada;
  - usam o relógio de São Paulo;
  - avisam o autor e quem foi mencionado.
- **Checklist:** a marcação fica guardada pela posição do item. Se o autor reordenar os itens ao editar, as marcas podem cair em outro item; os itens além do novo total são limpos.
- **Busca:** a busca de texto usa `LIKE`, suficiente para o volume esperado. Se o volume crescer, migrar para o índice FULLTEXT que já existe.
- **Anexos no teste:** o ambiente de testes grava em `uploads/calendario`, que é a mesma pasta `uploads` da produção, numa subpasta só do calendário.
- **Exclusão:** quem apagou não tem como desfazer pela tela. Para restaurar, um admin limpa `excluido_em` no banco.
