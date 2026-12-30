// Totales y porcentajes de las distribuciones de la analítica.
// Los porcentajes siempre se calculan sobre el total de la distribución
// (unidades o códigos), nunca sobre la categoría más grande.

export function totalDiferencias(indicadores = {}, sobrantes = {}) {
  return (
    (Number(indicadores.faltantes) || 0) +
    (Number(sobrantes.confirmados) || 0) +
    (Number(sobrantes.pendientes) || 0)
  );
}

export function totalEstados(estados = {}) {
  return ['ok', 'faltante', 'sobrante', 'sinConteo']
    .reduce((suma, clave) => suma + (Number(estados[clave]) || 0), 0);
}

export function porcentajeDe(valor, total) {
  const t = Number(total) || 0;
  if (t <= 0) return 0;
  return Math.round(((Number(valor) || 0) / t) * 100);
}
