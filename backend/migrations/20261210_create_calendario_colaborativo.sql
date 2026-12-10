-- Workscape Pulse | Calendário Colaborativo (aba "Calendário" da Agenda).
-- Só aplicar no banco de TESTE enquanto WORKSCAPE_PULSE_CALENDAR_ENABLED não for liberada pelo dono.
-- Desfazer: migrations/down/20261210_create_calendario_colaborativo.down.sql
-- A data operacional (data_operacional) é independente da data de criação; datas no fuso America/Sao_Paulo.

CREATE TABLE IF NOT EXISTS calendario_notas (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    data_operacional DATE NOT NULL,
    autor_id INT NOT NULL,
    setor_id INT DEFAULT NULL,
    conteudo TEXT NOT NULL,
    prioridade VARCHAR(12) NOT NULL DEFAULT 'normal',
    os_numero VARCHAR(20) DEFAULT NULL,
    fixada TINYINT(1) NOT NULL DEFAULT 0,
    fixada_por INT DEFAULT NULL,
    lembrete_em DATETIME DEFAULT NULL,
    lembrete_enviado TINYINT(1) NOT NULL DEFAULT 0,
    serie_id INT DEFAULT NULL,
    origem_id INT DEFAULT NULL,
    checklist_total SMALLINT NOT NULL DEFAULT 0,
    versao INT NOT NULL DEFAULT 1,
    editada TINYINT(1) NOT NULL DEFAULT 0,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    excluido_em DATETIME DEFAULT NULL,
    excluido_por INT DEFAULT NULL,
    KEY idx_cal_notas_dia (empresa_id, data_operacional, excluido_em),
    KEY idx_cal_notas_os (empresa_id, os_numero),
    KEY idx_cal_notas_autor (empresa_id, autor_id),
    KEY idx_cal_notas_lembrete (lembrete_enviado, lembrete_em),
    FULLTEXT KEY ft_cal_notas_conteudo (conteudo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_edicoes (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    nota_id INT NOT NULL,
    versao INT NOT NULL,
    conteudo TEXT NOT NULL,
    prioridade VARCHAR(12) NOT NULL,
    os_numero VARCHAR(20) DEFAULT NULL,
    editor_id INT NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_cal_edicoes_nota (nota_id, versao)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_comentarios (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    nota_id INT NOT NULL,
    empresa_id INT NOT NULL,
    autor_id INT NOT NULL,
    texto VARCHAR(2000) NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    excluido_em DATETIME DEFAULT NULL,
    excluido_por INT DEFAULT NULL,
    KEY idx_cal_coment_nota (nota_id, excluido_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_ciencias (
    nota_id INT NOT NULL,
    usuario_id INT NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (nota_id, usuario_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_checks (
    nota_id INT NOT NULL,
    item SMALLINT NOT NULL,
    marcado_por INT NOT NULL,
    marcado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (nota_id, item)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_anexos (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    nota_id INT NOT NULL,
    empresa_id INT NOT NULL,
    autor_id INT NOT NULL,
    nome VARCHAR(200) NOT NULL,
    caminho VARCHAR(200) NOT NULL,
    mime VARCHAR(60) NOT NULL,
    tamanho INT NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    excluido_em DATETIME DEFAULT NULL,
    KEY idx_cal_anexos_nota (nota_id, excluido_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendario_rascunhos (
    usuario_id INT NOT NULL,
    data_operacional DATE NOT NULL,
    empresa_id INT NOT NULL,
    conteudo TEXT NOT NULL,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (usuario_id, data_operacional)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
