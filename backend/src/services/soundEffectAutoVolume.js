export const CARLINHOS_USER_ID = 34;
export const SOUND_EFFECT_AUTO_VOLUME_PERCENT = 100;
export const SOUND_EFFECT_AUTO_VOLUME_DELAY_MS = 1800;

/** O Carlinhos deve ter o som do PC reativado antes de receber um efeito. */
export const deveAumentarVolumeAntesDoEfeito = (usuario = {}) => (
  Number(usuario?.id) === CARLINHOS_USER_ID
);

export const pedidoDeVolumeParaEfeito = () => ({
  nivel: SOUND_EFFECT_AUTO_VOLUME_PERCENT,
  windows: true,
});
