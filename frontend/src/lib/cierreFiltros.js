export const FILTROS_CIERRE = [
  { k: 'TODOS', label: 'Todos con diferencias' },
  { k: 'FALTANTE', label: 'Faltantes' },
  { k: 'SOBRANTE', label: 'Sobrantes detectados' },
  { k: 'SOBRANTE_CONFIRMADO', label: 'Sobrantes confirmados' },
  { k: 'SOBRANTE_PENDIENTE', label: 'Sobrantes pendientes' },
  { k: 'MIXTAS', label: 'Diferencias mixtas' },
  { k: 'NA_IDENTIFICADO', label: 'N/A identificados' },
  { k: 'NA_SIN_IDENTIFICAR', label: 'N/A sin identificar' },
];

// "Diferencias mixtas" es un estado exclusivo de la vista por referencia.
export const FILTROS_CIERRE_CODIGO = FILTROS_CIERRE.filter((f) => f.k !== 'MIXTAS');

export function filtrosParaVista(vista) {
  return vista === 'CODIGO' ? FILTROS_CIERRE_CODIGO : FILTROS_CIERRE;
}

export const POR_PAGINA_CIERRE = 25;

export function coincideFiltroCierre(filtro, item, codigosRel = []) {
  if (filtro === 'TODOS') return true;
  if (filtro === 'FALTANTE') return (item.faltantes ?? item.faltante) > 0;
  if (filtro === 'SOBRANTE') return (item.sobrantes ?? item.sobrante) > 0;
  if (filtro === 'SOBRANTE_CONFIRMADO') return item.sobrantesConfirmados > 0;
  if (filtro === 'SOBRANTE_PENDIENTE') return item.sobrantesPendientes > 0;
  if (filtro === 'MIXTAS') return item.estado === 'DIFERENCIAS MIXTAS';
  if (filtro === 'NA_IDENTIFICADO') return codigosRel.some((c) => c.estadoIdentificacion === 'N/A IDENTIFICADO');
  if (filtro === 'NA_SIN_IDENTIFICAR') return codigosRel.some((c) => c.estadoIdentificacion === 'N/A SIN IDENTIFICAR');
  return true;
}

function textoDeItem(item) {
  return [
    item.codigoBarras, item.referencia, item.descripcion,
    item.item, item.detalle1, item.detalle2, item.genero, item.estilo, item.subGrupo,
  ].filter(Boolean).join(' ').toLowerCase();
}

export function aplicarFiltrosCierre({
  vista = 'REFERENCIA',
  porReferencia = [],
  porCodigo = [],
  codigosPorRef = new Map(),
  filtro = 'TODOS',
  texto = '',
  orden = 'faltantes',
}) {
  const q = String(texto || '').trim().toLowerCase();
  const base = vista === 'REFERENCIA' ? porReferencia : porCodigo.filter((c) => c.faltante > 0 || c.sobrante > 0);
  const filtroEfectivo = vista === 'CODIGO' && filtro === 'MIXTAS' ? 'TODOS' : filtro;
  return base
    .filter((item) => coincideFiltroCierre(
      filtroEfectivo,
      item,
      vista === 'REFERENCIA' ? (codigosPorRef.get(item.referencia) || []) : [item],
    ))
    .filter((item) => {
      if (!q) return true;
      if (textoDeItem(item).includes(q)) return true;
      // Desde la vista por referencia, buscar un código de barras individual
      // debe devolver la referencia a la que pertenece (incluidos códigos exactos).
      if (vista === 'REFERENCIA') {
        return (codigosPorRef.get(item.referencia) || []).some((c) => textoDeItem(c).includes(q));
      }
      return false;
    })
    .slice()
    .sort((a, b) => {
      const fA = a.faltantes ?? a.faltante;
      const fB = b.faltantes ?? b.faltante;
      const sA = a.sobrantes ?? a.sobrante;
      const sB = b.sobrantes ?? b.sobrante;
      return orden === 'faltantes' ? (fB - fA || sB - sA) : (sB - sA || fB - fA);
    });
}

export function paginarCierre(filas, pagina = 1, porPagina = POR_PAGINA_CIERRE) {
  const totalPaginas = Math.max(1, Math.ceil(filas.length / porPagina));
  const actual = Math.min(Math.max(1, pagina), totalPaginas);
  return {
    totalPaginas,
    paginaActual: actual,
    visibles: filas.slice((actual - 1) * porPagina, actual * porPagina),
  };
}
