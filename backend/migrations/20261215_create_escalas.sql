-- Escalas | quem trabalha e quem folga (aba "Escalas" da Agenda).
-- Só aplicar no banco de TESTE enquanto WORKSCAPE_ESCALAS_ENABLED não for liberada pelo dono.
-- Desfazer: migrations/down/20261215_create_escalas.down.sql

CREATE TABLE IF NOT EXISTS escala_pessoas (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    nome VARCHAR(80) NOT NULL,
    grupo VARCHAR(8) NOT NULL DEFAULT 'rua',
    usuario_id INT DEFAULT NULL,
    entrada CHAR(5) NOT NULL DEFAULT '08:00',
    saida CHAR(5) NOT NULL DEFAULT '17:00',
    ordem INT NOT NULL DEFAULT 0,
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_escala_pessoas (empresa_id, ativo, grupo, ordem)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS escala_dias (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    pessoa_id INT NOT NULL,
    data DATE NOT NULL,
    tipo VARCHAR(10) NOT NULL,
    entrada CHAR(5) DEFAULT NULL,
    saida CHAR(5) DEFAULT NULL,
    nota VARCHAR(200) DEFAULT NULL,
    atualizado_por INT DEFAULT NULL,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_escala_dia (pessoa_id, data),
    KEY idx_escala_dias (empresa_id, data)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS escala_regras (
    empresa_id INT NOT NULL PRIMARY KEY,
    config TEXT NOT NULL,
    atualizado_por INT DEFAULT NULL,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
