import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicarFiltrosCierre, paginarCierre } from '../src/lib/cierreFiltros.js';

const porCodigo = [
  { codigoBarras: '000123', referencia: 'REF-A', descripcion: 'Sobrante', faltante: 0, sobrante: 5, sobrantesConfirmados: 2, sobrantesPendientes: 3, estadoCuantitativo: 'SOBRANTE', estadoIdentificacion: 'N/A IDENTIFICADO' },
  { codigoBarras: '000124', referencia: 'REF-A', descripcion: 'Faltante', faltante: 3, sobrante: 0, sobrantesConfirmados: 0, sobrantesPendientes: 0, estadoCuantitativo: 'FALTANTE', estadoIdentificacion: 'NO APLICA' },
  { codigoBarras: '000125', referencia: 'REF-B', descripcion: 'Sobrante NA', faltante: 0, sobrante: 1, sobrantesConfirmados: 0, sobrantesPendientes: 1, estadoCuantitativo: 'SOBRANTE', estadoIdentificacion: 'N/A SIN IDENTIFICAR' },
  { codigoBarras: '000126', referencia: 'REF-C', descripcion: 'Exacto', faltante: 0, sobrante: 0, sobrantesConfirmados: 0, sobrantesPendientes: 0, estadoCuantitativo: 'OK', estadoIdentificacion: 'NO APLICA' },
];
const codigosPorRef = new Map([['REF-A', porCodigo.slice(0, 2)], ['REF-B', [porCodigo[2]]]]);
const porReferencia = [
  { referencia: 'REF-A', descripcion: 'Mixta', faltantes: 3, sobrantes: 5, sobrantesConfirmados: 2, sobrantesPendientes: 3, estado: 'DIFERENCIAS MIXTAS' },
  { referencia: 'REF-B', descripcion: 'Sobrante NA', faltantes: 0, sobrantes: 1, sobrantesConfirmados: 0, sobrantesPendientes: 1, estado: 'SOBRANTE' },
];

test('filtros de diferencias, confirmaciones, mixtas y N/A', () => {
  const args = { porCodigo, porReferencia, codigosPorRef };
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'FALTANTE' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'SOBRANTE' }).length, 2);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'SOBRANTE_CONFIRMADO' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'SOBRANTE_PENDIENTE' }).length, 2);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'REFERENCIA', filtro: 'MIXTAS' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'NA_IDENTIFICADO' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'CODIGO', filtro: 'NA_SIN_IDENTIFICAR' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, vista: 'REFERENCIA', filtro: 'NA_SIN_IDENTIFICAR' }).length, 1);
});

test('búsqueda por código, referencia o descripción y ordenamiento', () => {
  const args = { porCodigo, vista: 'CODIGO', filtro: 'TODOS' };
  assert.equal(aplicarFiltrosCierre({ ...args, texto: '000123' }).length, 1);
  assert.equal(aplicarFiltrosCierre({ ...args, texto: 'REF-A' }).length, 2);
  assert.equal(aplicarFiltrosCierre({ ...args, texto: 'sobrante na' }).length, 1);
  const porFalt = aplicarFiltrosCierre({ ...args, orden: 'faltantes' });
  assert.equal(porFalt[0].codigoBarras, '000124');
  const porSobr = aplicarFiltrosCierre({ ...args, orden: 'sobrantes' });
  assert.equal(porSobr[0].codigoBarras, '000123');
});

test('paginación y estado sin diferencias', () => {
  const filas = Array.from({ length: 30 }, (_, i) => ({ codigoBarras: String(i) }));
  const p1 = paginarCierre(filas, 1, 25);
  assert.equal(p1.totalPaginas, 2);
  assert.equal(p1.visibles.length, 25);
  const p2 = paginarCierre(filas, 99, 25);
  assert.equal(p2.paginaActual, 2);
  assert.equal(p2.visibles.length, 5);
  assert.equal(aplicarFiltrosCierre({ vista: 'REFERENCIA', porReferencia: [], porCodigo: [], filtro: 'TODOS' }).length, 0);
});
