import test from 'node:test';
import assert from 'node:assert/strict';
import { porcentajeDe, totalDiferencias, totalEstados } from '../src/lib/analiticaGraficas.js';
import { crearProgramadorRefresco } from '../src/lib/refreshCoalescer.js';

test('porcentajes usan el total de la distribución, no el máximo de una categoría', () => {
  const indicadores = { faltantes: 3 };
  const sobrantes = { confirmados: 2, pendientes: 5 };
  const total = totalDiferencias(indicadores, sobrantes);
  assert.equal(total, 10);
  assert.equal(porcentajeDe(3, total), 30);
  assert.equal(porcentajeDe(2, total), 20);
  assert.equal(porcentajeDe(5, total), 50);
  assert.equal(porcentajeDe(0, 0), 0);

  const estados = { ok: 6, faltante: 2, sobrante: 1, sinConteo: 1 };
  const totEst = totalEstados(estados);
  assert.equal(totEst, 10);
  assert.equal(porcentajeDe(estados.ok, totEst), 60);
  assert.equal(porcentajeDe(estados.faltante, totEst), 20);
  assert.equal(porcentajeDe(estados.sobrante, totEst), 10);
  assert.equal(porcentajeDe(estados.sinConteo, totEst), 10);
});

function crearReloj() {
  let ahora = 0;
  let id = 0;
  const tareas = new Map();
  const setTimeoutFn = (fn, ms) => {
    const clave = ++id;
    tareas.set(clave, { fn, en: ahora + ms });
    return clave;
  };
  const clearTimeoutFn = (clave) => tareas.delete(clave);
  const avanzar = async (ms) => {
    const destino = ahora + ms;
    while (true) {
      const prox = [...tareas.entries()]
        .filter(([, t]) => t.en <= destino)
        .sort((a, b) => a[1].en - b[1].en)[0];
      if (!prox) break;
      ahora = prox[1].en;
      tareas.delete(prox[0]);
      prox[1].fn();
      await new Promise((r) => setImmediate(r));
    }
    ahora = destino;
  };
  return { setTimeoutFn, clearTimeoutFn, avanzar };
}

test('escaneos continuos: agrupa eventos, respeta tope de espera y no satura el backend', async () => {
  const reloj = crearReloj();
  const resultados = [];
  let resueltas = 0;
  const programador = crearProgramadorRefresco({
    fetcher: async () => ++resueltas,
    onResultado: (d) => resultados.push(d),
    ...reloj,
    debounceMs: 700,
    maxEsperaMs: 2500,
  });

  // 30 escaneos separados por 100 ms: sin tope, el debounce nunca dispararía.
  for (let i = 0; i < 30; i++) {
    programador.programarEvento();
    await reloj.avanzar(100);
  }
  assert.ok(programador.getPeticiones() >= 1, 'debe refrescar durante escaneos continuos');
  assert.ok(programador.getPeticiones() <= 2, 'no debe hacer una petición por lectura');
  assert.equal(resultados.length, programador.getPeticiones());
  programador.detener();
});

test('respuestas fuera de orden no sobrescriben datos recientes', async () => {
  const pendientes = [];
  const resultados = [];
  const programador = crearProgramadorRefresco({
    fetcher: () => new Promise((resolve) => pendientes.push(resolve)),
    onResultado: (d) => resultados.push(d),
  });

  const p1 = programador.inmediato();
  assert.equal(pendientes.length, 1);
  // Refresco manual nuevo: aborta/invalida la petición anterior.
  const p2 = programador.inmediato();
  assert.equal(pendientes.length, 2);

  // Llega primero la respuesta vieja y luego la nueva.
  pendientes[0]({ version: 1 });
  await p1;
  assert.deepEqual(resultados, []);
  pendientes[1]({ version: 2 });
  await p2;
  assert.deepEqual(resultados, [{ version: 2 }]);
  programador.detener();
});

test('como máximo una petición en vuelo y una sola reposición al terminar', async () => {
  const reloj = crearReloj();
  const resueltas = [];
  let resolverActual = null;
  const programador = crearProgramadorRefresco({
    fetcher: () => new Promise((resolve) => { resolverActual = resolve; }),
    onResultado: (d) => resueltas.push(d),
    ...reloj,
    debounceMs: 700,
    maxEsperaMs: 2500,
  });

  programador.programarEvento();
  await reloj.avanzar(700);
  assert.equal(programador.getPeticiones(), 1);
  assert.equal(programador.getEnVuelo(), true);

  // Llegan varios eventos mientras la consulta está en vuelo.
  programador.programarEvento();
  programador.programarEvento();
  programador.programarEvento();
  await reloj.avanzar(3000);
  assert.equal(programador.getPeticiones(), 1, 'no se lanzan consultas mientras hay una en vuelo');

  resolverActual({ ok: 1 });
  await new Promise((r) => setImmediate(r));
  await reloj.avanzar(700);
  assert.equal(programador.getPeticiones(), 2, 'se agenda una sola reposición');
  assert.equal(programador.getEnVuelo(), true);
  resolverActual({ ok: 2 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(resueltas, [{ ok: 1 }, { ok: 2 }]);
  programador.detener();
});
