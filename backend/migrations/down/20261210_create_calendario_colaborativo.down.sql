-- Desfaz 20261210_create_calendario_colaborativo.sql. APAGA todas as anotações do calendário.
-- Antes, se quiser guardar: mysqldump <banco> calendario_notas calendario_edicoes calendario_comentarios calendario_ciencias calendario_checks calendario_anexos calendario_rascunhos > backup.sql
DROP TABLE IF EXISTS calendario_rascunhos;
DROP TABLE IF EXISTS calendario_anexos;
DROP TABLE IF EXISTS calendario_checks;
DROP TABLE IF EXISTS calendario_ciencias;
DROP TABLE IF EXISTS calendario_comentarios;
DROP TABLE IF EXISTS calendario_edicoes;
DROP TABLE IF EXISTS calendario_notas;
