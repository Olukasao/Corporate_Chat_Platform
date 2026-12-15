-- Escalas | equipe do técnico de rua (manutencao ou instalacao), para separar a grade em duas seções.
-- Desfazer: migrations/down/20261215d_escala_equipe.down.sql
ALTER TABLE escala_pessoas ADD COLUMN equipe VARCHAR(12) NULL;
