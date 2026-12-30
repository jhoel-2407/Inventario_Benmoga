import { prisma } from "../lib/prisma.js";
import { comparativoDeInventario, estadoDeProducto } from "./comparativo.service.js";

// Analítica agregada del inventario activo de una tienda.
// Reutiliza comparativoDeInventario para no duplicar reglas de pertenencia a
// la maestra, identificación de N/A ni cálculos de existencia/contado.
export async function analiticaInventarioActivo(localIdParam) {
  const localId = Number(localIdParam);
  if (!Number.isInteger(localId) || localId <= 0) {
    const error = new Error("localId invalido.");
    error.status = 400;
    throw error;
  }

  const local = await prisma.local.findUnique({ where: { id: localId }, select: { id: true, nombre: true } });
  if (!local) {
    const error = new Error("Local no encontrado.");
    error.status = 404;
    throw error;
  }

  const inventario = await prisma.inventario.findFirst({
    where: { estado: "ACTIVO", localId },
    orderBy: { fechaInventario: "desc" },
    select: { id: true, nombre: true, estado: true, fechaInventario: true, localId: true },
  });

  const vacio = {
    inventario: null,
    local,
    actualizadoEn: new Date().toISOString(),
    indicadores: {
      unidadesMaestra: 0,
      unidadesEscaneadas: 0,
      diferenciaNeta: 0,
      faltantes: 0,
      sobrantes: 0,
      exactitud: null,
      sobrantesConfirmados: 0,
      sobrantesPendientes: 0,
    },
    estados: { ok: 0, faltante: 0, sobrante: 0, sinConteo: 0 },
    na: { codigosDistintos: 0, unidades: 0, identificados: 0, sinIdentificar: 0, unidadesIdentificadas: 0, unidadesSinIdentificar: 0 },
    sobrantes: { detectados: 0, confirmados: 0, pendientes: 0, advertencias: [] },
  };
  if (!inventario) return vacio;

  const filas = await comparativoDeInventario(inventario.id);
  const confirmaciones = await prisma.clasificacionCodigo.findMany({
    where: { inventarioId: inventario.id, clasificacion: "SOBRANTE_PROPIO" },
    select: { codigoBarras: true, cantidad: true },
  });
  const confirmadoPorCodigo = new Map();
  for (const c of confirmaciones) {
    confirmadoPorCodigo.set(c.codigoBarras, (confirmadoPorCodigo.get(c.codigoBarras) || 0) + (Number(c.cantidad) || 0));
  }
  // Un código confirmado puede quedarse sin lecturas si luego se eliminan sus
  // escaneos. Se reporta como advertencia, sin borrar ni ajustar el registro.
  const codigosConLecturas = new Set(
    filas.filter((f) => Number(f.contado) > 0).map((f) => f.codigoBarras),
  );

  let unidadesMaestra = 0, unidadesEscaneadas = 0, faltantes = 0, sobrantes = 0;
  let sumaMin = 0, sumaMax = 0;
  const estados = { ok: 0, faltante: 0, sobrante: 0, sinConteo: 0 };
  const na = { codigosDistintos: 0, unidades: 0, identificados: 0, sinIdentificar: 0, unidadesIdentificadas: 0, unidadesSinIdentificar: 0 };
  let sobrantesConfirmados = 0, sobrantesPendientes = 0;
  const advertencias = [];

  for (const f of filas) {
    const existencia = Number(f.existenciaInicial) || 0;
    const contado = Number(f.contado) || 0;
    const falt = Math.max(existencia - contado, 0);
    const sobr = Math.max(contado - existencia, 0);

    unidadesMaestra += existencia;
    unidadesEscaneadas += contado;
    faltantes += falt;
    sobrantes += sobr;
    sumaMin += Math.min(existencia, contado);
    sumaMax += Math.max(existencia, contado);

    const estado = estadoDeProducto(contado, existencia);
    if (estado === "OK") estados.ok += 1;
    else if (estado === "FALTANTE") estados.faltante += 1;
    else if (estado === "SOBRANTE") estados.sobrante += 1;
    else if (estado === "SIN CONTEO") estados.sinConteo += 1;

    if (f.esDesconocido) {
      na.codigosDistintos += 1;
      na.unidades += contado;
      if (f.identificado) {
        na.identificados += 1;
        na.unidadesIdentificadas += contado;
      } else {
        na.sinIdentificar += 1;
        na.unidadesSinIdentificar += contado;
      }
    }

    const confirmado = confirmadoPorCodigo.get(f.codigoBarras) || 0;
    if (confirmado > 0) {
      const disponibles = sobr;
      sobrantesConfirmados += Math.min(confirmado, disponibles);
      if (codigosConLecturas.has(f.codigoBarras) && confirmado > disponibles) {
        advertencias.push({
          tipo: "exceso_confirmado",
          codigoBarras: f.codigoBarras,
          confirmado,
          disponibles,
          exceso: confirmado - disponibles,
        });
      }
    }
    sobrantesPendientes += Math.max(sobr - confirmado, 0);
  }

  for (const [codigoBarras, confirmado] of confirmadoPorCodigo) {
    if (confirmado > 0 && !codigosConLecturas.has(codigoBarras)) {
      advertencias.push({ tipo: "sin_lecturas", codigoBarras, confirmado });
    }
  }

  const exactitud = sumaMax > 0 ? Math.round((sumaMin / sumaMax) * 10000) / 100 : null;

  return {
    inventario,
    local,
    actualizadoEn: new Date().toISOString(),
    indicadores: {
      unidadesMaestra,
      unidadesEscaneadas,
      diferenciaNeta: unidadesEscaneadas - unidadesMaestra,
      faltantes,
      sobrantes,
      exactitud,
      sobrantesConfirmados,
      sobrantesPendientes,
    },
    estados,
    na,
    sobrantes: {
      detectados: sobrantes,
      confirmados: sobrantesConfirmados,
      pendientes: sobrantesPendientes,
      advertencias,
    },
  };
}
