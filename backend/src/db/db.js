import mysql from "mysql2/promise";


const db = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "chat",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "chat_interno",
  port: Number(process.env.DB_PORT || 3306),
  // O padrão do mysql2 é 10 conexões para tudo (chat, OLT, agenda, avisos): com algumas presas em consultas lentas,
  // abrir uma conversa ficava na fila por vários segundos. O MySQL aceita 151; o pico de uso medido foi 17.
  connectionLimit: Math.max(5, Number(process.env.DB_POOL_SIZE || 25)),
  enableKeepAlive: true,
});

/** Quantas consultas estão esperando uma conexão livre agora (para o registro do chat). */
export const filaDoPool = () => db.pool?._connectionQueue?.length ?? 0;
export default db;
