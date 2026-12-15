-- Escalas | horas extras lançadas por pessoa e dia (paga ou banco de horas).
-- Só aplicar no banco de TESTE enquanto WORKSCAPE_ESCALAS_ENABLED não for liberada pelo dono.
-- Desfazer: migrations/down/20261215b_escala_extras.down.sql
CREATE TABLE IF NOT EXISTS escala_extras (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    empresa_id INT NOT NULL,
    pessoa_id INT NOT NULL,
    data DATE NOT NULL,
    minutos INT NOT NULL,
    destino VARCHAR(6) NOT NULL,
    motivo VARCHAR(200) DEFAULT NULL,
    criado_por INT DEFAULT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    excluido_em DATETIME DEFAULT NULL,
    excluido_por INT DEFAULT NULL,
    KEY idx_escala_extras (empresa_id, data, excluido_em),
    KEY idx_escala_extras_pessoa (pessoa_id, destino, excluido_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
