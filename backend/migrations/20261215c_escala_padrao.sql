-- Escalas | modelo semanal por pessoa (dias de folga que se repetem, com rodízio de 1 a 4 semanas).
-- Só aplicar no banco de TESTE até o dono liberar. Desfazer: migrations/down/20261215c_escala_padrao.down.sql
ALTER TABLE escala_pessoas ADD COLUMN padrao TEXT NULL;
