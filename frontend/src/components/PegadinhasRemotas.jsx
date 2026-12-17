import { useEffect } from "react";
import { socket } from "../services/socket";
import { tocarEfeitoPegadinha, pararEfeitoPegadinha, EFEITOS_PEGADINHA } from "../services/pegadinhas";

/** Ouve as pegadinhas visuais enviadas pelo dono (Lucas) e desenha o efeito no chat interno web. */
export default function PegadinhasRemotas() {
  useEffect(() => {
    const permitidos = new Set(EFEITOS_PEGADINHA);
    const aoReceber = (dados = {}) => {
      const efeito = String(dados.effect || "").trim().toLowerCase();
      if (permitidos.has(efeito)) tocarEfeitoPegadinha(efeito);
    };
    const aoParar = () => pararEfeitoPegadinha();
    socket.on("play-prank-effect", aoReceber);
    socket.on("stop-prank-effect", aoParar);
    return () => {
      socket.off("play-prank-effect", aoReceber);
      socket.off("stop-prank-effect", aoParar);
      pararEfeitoPegadinha();
    };
  }, []);
  return null;
}
