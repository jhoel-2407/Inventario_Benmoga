// Programador de refresco para la analítica en tiempo real.
// - Agrupa eventos consecutivos (debounce) con un tope de espera para que los
//   escaneos continuos sigan actualizando la vista.
// - Como máximo una petición en vuelo: si llegan eventos mientras se consulta,
//   se agenda una sola reposición al terminar.
// - Cada petición lleva un número de secuencia y un AbortController, de modo
//   que una respuesta tardía nunca sobrescribe datos más recientes.

export function crearProgramadorRefresco({
  fetcher,
  onResultado,
  onError,
  debounceMs = 700,
  maxEsperaMs = 2500,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  let activo = true;
  let timer = null;
  let maxTimer = null;
  let enVuelo = false;
  let pendiente = false;
  let seq = 0;
  let controlActual = null;
  let peticiones = 0;

  const limpiarTemporizadores = () => {
    if (timer !== null) { clearTimeoutFn(timer); timer = null; }
    if (maxTimer !== null) { clearTimeoutFn(maxTimer); maxTimer = null; }
  };

  const programar = () => {
    if (!activo) return;
    if (enVuelo) { pendiente = true; return; }
    pendiente = true;
    if (timer !== null) clearTimeoutFn(timer);
    if (maxTimer === null) {
      maxTimer = setTimeoutFn(() => { maxTimer = null; ejecutar(); }, maxEsperaMs);
    }
    timer = setTimeoutFn(() => { timer = null; ejecutar(); }, debounceMs);
  };

  const ejecutar = async (forzar = false) => {
    limpiarTemporizadores();
    if (!activo || (enVuelo && !forzar)) { if (activo) pendiente = true; return; }
    enVuelo = true;
    pendiente = false;
    const miSeq = ++seq;
    const control = typeof AbortController !== 'undefined' ? new AbortController() : null;
    controlActual = control;
    peticiones += 1;
    try {
      const datos = await fetcher(control ? control.signal : undefined);
      if (activo && miSeq === seq) onResultado?.(datos);
    } catch (error) {
      if (activo && miSeq === seq && error?.name !== 'AbortError') onError?.(error);
    } finally {
      if (miSeq === seq) {
        enVuelo = false;
        controlActual = null;
        if (activo && pendiente) { pendiente = false; programar(); }
      }
    }
  };

  const inmediato = () => {
    if (!activo) return;
    limpiarTemporizadores();
    if (controlActual) controlActual.abort();
    seq += 1; // invalida cualquier respuesta en vuelo
    pendiente = false;
    return ejecutar(true);
  };

  const programarEvento = () => { programar(); };

  const detener = () => {
    activo = false;
    limpiarTemporizadores();
    if (controlActual) controlActual.abort();
    controlActual = null;
  };

  return {
    programarEvento,
    inmediato,
    detener,
    getPeticiones: () => peticiones,
    getEnVuelo: () => enVuelo,
  };
}
