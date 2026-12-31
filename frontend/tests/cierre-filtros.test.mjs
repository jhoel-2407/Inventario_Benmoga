import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicarFiltrosCierre, filtrosParaVista, paginarCierre } from '../src/lib/cierreFiltros.js';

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

test('búsqueda por código desde la vista por referencia (incluye códigos exactos)', () => {
  const args = { vista: 'REFERENCIA', porReferencia, porCodigo, codigosPorRef, filtro: 'TODOS' };
  assert.equal(aplicarFiltrosCierre({ ...args, texto: '000124' })[0]?.referencia, 'REF-A');
  assert.equal(aplicarFiltrosCierre({ ...args, texto: '000126' }).length, 0, 'un código exacto sin diferencias no crea una fila de referencia afectada');
  const conExacto = [
    { ...porCodigo[3], subGrupo: 'JEANS CABALLERO', referencia: 'REF-C' },
  ];
  const mapa = new Map([...codigosPorRef, ['REF-C', conExacto]]);
  const refs = [...porReferencia, { referencia: 'REF-C', descripcion: 'Exacto', faltantes: 0, sobrantes: 0, estado: 'OK' }];
  const res = aplicarFiltrosCierre({ ...args, porReferencia: refs, codigosPorRef: mapa, texto: '000126' });
  assert.equal(res.length, 1, 'al incluir códigos exactos en la referencia, el código se encuentra desde la vista por referencia');
  assert.equal(res[0].referencia, 'REF-C');
  assert.equal(aplicarFiltrosCierre({ ...args, porReferencia: refs, codigosPorRef: mapa, texto: 'jeans caballero' })[0].referencia, 'REF-C');
});

test('MIXTAS solo aplica a la vista por referencia', () => {
  assert.ok(!filtrosParaVista('CODIGO').some((f) => f.k === 'MIXTAS'));
  assert.ok(filtrosParaVista('REFERENCIA').some((f) => f.k === 'MIXTAS'));
  const codigoConMixtas = aplicarFiltrosCierre({ vista: 'CODIGO', porCodigo, porReferencia, codigosPorRef, filtro: 'MIXTAS' });
  assert.equal(codigoConMixtas.length, 3, 'en vista código MIXTAS no se ofrece y equivale a TODOS con diferencias');
  assert.ok(!codigoConMixtas.some((c) => c.codigoBarras === '000126'));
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
