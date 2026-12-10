-- Calendário colaborativo: guarda quem fez a última edição (mostrado como "editada por ... às ...").
-- Desfazer: migrations/down/20261210b_calendario_editado_por.down.sql
ALTER TABLE calendario_notas
    ADD COLUMN editado_por INT DEFAULT NULL AFTER editada,
    ADD COLUMN editado_em DATETIME DEFAULT NULL AFTER editado_por;
