import { prisma } from "../lib/prisma.js";
import { emitirLocal } from "../lib/realtime.js";
import { bloquearInventariosDelLocal, errorDeEstado } from "../lib/inventarioLock.js";
import { comparativoDeInventario, estadoDeProducto } from "./comparativo.service.js";
import { invalidarInventarioCache } from "./escaneos.service.js";
import { generarReporteExcel } from "./reportes.service.js";

const CONFIRMACION = "SOBRANTE_PROPIO";
const n = (v) => Number(v) || 0;

function estadoIdentificacion(f) {
  if (!f.esDesconocido) return "NO APLICA";
  return f.identificado ? "N/A IDENTIFICADO" : "N/A SIN IDENTIFICAR";
}

function referenciaEfectiva(f) {
  const base = f.esDesconocido
    ? (f.identificacion?.referencia || "")
    : (f.referencia || f.item || f.estilo || "");
  return String(base || "").trim() || String(f.codigoBarras || "").trim() || "SIN REFERENCIA";
}

// Zonas donde se registraron lecturas, vinculando los escaneos normales al
// código real del producto del inventario (aunque el lector haya corregido el
// último dígito) y las novedades a su código leído. Una sola consulta.
async function zonasPorCodigo(client, inventarioId) {
  const filas = await client.$queryRaw`
    SELECT codigoBarras,
           GROUP_CONCAT(DISTINCT numero ORDER BY numero SEPARATOR ', ') AS zonas
    FROM (
      SELECT p.codigoBarras AS codigoBarras, z.numero
      FROM Escaneo e
      JOIN InventarioProducto ip ON ip.id = e.inventarioProductoId
      JOIN Producto p ON p.id = ip.productoId
      JOIN Zona z ON z.id = e.zonaId
      WHERE e.inventarioId = ${inventarioId}
      UNION ALL
      SELECT n.codigoLeido AS codigoBarras, z.numero
      FROM EscaneoNovedad n
      JOIN Zona z ON z.id = n.zonaId
      WHERE n.inventarioId = ${inventarioId}
    ) l
    GROUP BY codigoBarras
  `;
  const mapa = new Map();
  for (const r of filas) mapa.set(String(r.codigoBarras), String(r.zonas || ""));
  return mapa;
}

// Criterio único de zonas y sesiones del inventario: zonas propias del
// inventario + zonas compartidas del mismo local (inventarioId = null).
function filtroZonasDelInventario(inventarioId, localId) {
  return {
    localId,
    OR: [{ inventarioId }, { inventarioId: null }],
  };
}

function estadoZona(z, fechaInventario, inventarioId) {
  const activas = (z.sesiones || []).filter((s) => s.estado === "ACTIVA").length;
  if (activas > 0) return "EN CONTEO";
  const terminada = (z.sesiones || []).some((s) => {
    if (s.estado !== "FINALIZADA") return false;
    // Las zonas propias pertenecen a este inventario; en zonas compartidas,
    // solo cuenta una finalización posterior al inicio del inventario actual.
    if (z.inventarioId === inventarioId) return true;
    return s.fin && new Date(s.fin) >= new Date(fechaInventario);
  });
  return terminada ? "TERMINADA" : "PENDIENTE";
}

// Construye el informe completo usando EXCLUSIVAMENTE el cliente recibido
// (en el cierre definitivo, el cliente transaccional `tx`).
export async function construirInformeCierre(client = prisma, inventarioId) {
  const inv = await client.inventario.findUnique({
    where: { id: inventarioId },
    include: {
      local: { select: { id: true, nombre: true } },
      creadoPor: { select: { id: true, nombre: true } },
      cerradoPor: { select: { id: true, nombre: true } },
    },
  });
  if (!inv) throw errorDeEstado("Inventario no encontrado.", 404);

  const [filas, confirmaciones, zonasLectura, zonas, sesionesActivas] = await Promise.all([
    comparativoDeInventario(inventarioId, client),
    client.clasificacionCodigo.findMany({
      where: { inventarioId, clasificacion: CONFIRMACION },
      select: { codigoBarras: true, cantidad: true },
    }),
    zonasPorCodigo(client, inventarioId),
    client.zona.findMany({
      where: filtroZonasDelInventario(inventarioId, inv.localId),
      select: {
        id: true, numero: true, nombre: true, tipo: true, activa: true, inventarioId: true,
        sesiones: { select: { estado: true, inicio: true, fin: true } },
      },
      orderBy: { numero: "asc" },
    }),
    client.sesionZona.count({
      where: { estado: "ACTIVA", zona: filtroZonasDelInventario(inventarioId, inv.localId) },
    }),
  ]);

  const confirmadoPorCodigo = new Map();
  for (const c of confirmaciones) {
    confirmadoPorCodigo.set(
      c.codigoBarras,
      (confirmadoPorCodigo.get(c.codigoBarras) || 0) + n(c.cantidad),
    );
  }
  const codigosConLecturas = new Set(
    filas.filter((f) => n(f.contado) > 0).map((f) => String(f.codigoBarras)),
  );
  const naSinIdentificar = new Set(
    filas.filter((f) => f.esDesconocido && !f.identificado).map((f) => String(f.codigoBarras)),
  );

  const advertencias = [];
  const porCodigo = [];
  let unidadesMaestra = 0;
  let unidadesEscaneadas = 0;
  let faltantes = 0;
  let sobrantes = 0;
  let sobrantesConfirmados = 0;
  let sobrantesPendientes = 0;
  let naIdentificados = 0;
  let naSinIdentificarCount = 0;
  let unidadesNaIdentificados = 0;
  let unidadesNaSinIdentificar = 0;

  for (const f of filas) {
    const codigoBarras = String(f.codigoBarras);
    const existencia = n(f.existenciaInicial);
    const contado = n(f.contado);
    const faltante = Math.max(existencia - contado, 0);
    const sobrante = Math.max(contado - existencia, 0);
    const confirmado = confirmadoPorCodigo.get(codigoBarras) || 0;
    const esNaSinIdentificar = naSinIdentificar.has(codigoBarras);
    // Un N/A sin identificar nunca se considera sobrante verdadero confirmado.
    const confirmadoValido = esNaSinIdentificar ? 0 : Math.min(confirmado, sobrante);
    const pendiente = Math.max(sobrante - confirmadoValido, 0);
    const estadoCuantitativo = estadoDeProducto(contado, existencia);
    const estadoIdent = estadoIdentificacion(f);

    unidadesMaestra += existencia;
    unidadesEscaneadas += contado;
    faltantes += faltante;
    sobrantes += sobrante;
    sobrantesConfirmados += confirmadoValido;
    sobrantesPendientes += pendiente;

    if (f.esDesconocido) {
      if (f.identificado) {
        naIdentificados += 1;
        unidadesNaIdentificados += contado;
      } else {
        naSinIdentificarCount += 1;
        unidadesNaSinIdentificar += contado;
      }
    }

    // Exceso sobre sobrantes detectados (solo si hay lecturas; las
    // confirmaciones sin lecturas se reportan una única vez más abajo).
    if (confirmado > 0 && codigosConLecturas.has(codigoBarras) && !esNaSinIdentificar && confirmado > sobrante) {
      advertencias.push({
        tipo: "exceso_confirmado",
        codigoBarras,
        confirmado,
        disponibles: sobrante,
        exceso: confirmado - sobrante,
      });
    }

    porCodigo.push({
      codigoBarras,
      referencia: referenciaEfectiva(f),
      item: f.item || "",
      descripcion: f.descripcion || "",
      detalle1: f.detalle1 || "",
      detalle2: f.detalle2 || "",
      genero: f.genero || "",
      estilo: f.estilo || "",
      subGrupo: f.subGrupo || "",
      existencia,
      contado,
      faltante,
      sobrante,
      sobrantesConfirmados: confirmadoValido,
      confirmadoRegistrado: confirmado,
      sobrantesPendientes: pendiente,
      diferenciaNeta: contado - existencia,
      estadoCuantitativo,
      estadoIdentificacion: estadoIdent,
      esDesconocido: !!f.esDesconocido,
      identificado: !!f.identificado,
      zonas: zonasLectura.get(codigoBarras) || "",
    });
  }

  // Una sola advertencia por código y tipo: sin lecturas o N/A sin identificar.
  for (const [codigoBarras, confirmado] of confirmadoPorCodigo) {
    if (confirmado <= 0) continue;
    if (!codigosConLecturas.has(codigoBarras)) {
      advertencias.push({ tipo: "sin_lecturas", codigoBarras, confirmado, disponibles: 0 });
    } else if (naSinIdentificar.has(codigoBarras)) {
      advertencias.push({ tipo: "na_sin_identificar", codigoBarras, confirmado, disponibles: 0 });
    }
  }

  // Agrupar TODOS los códigos de cada referencia (incluidos los exactos)
  // para que los totales de existencia/conteo sean completos, y mostrar
  // únicamente las referencias con diferencias individuales.
  const porReferenciaMap = new Map();
  for (const c of porCodigo) {
    const r = porReferenciaMap.get(c.referencia) || {
      referencia: c.referencia,
      descripcion: c.descripcion,
      codigos: 0,
      codigosAfectados: 0,
      existencia: 0,
      contado: 0,
      faltantes: 0,
      sobrantes: 0,
      sobrantesConfirmados: 0,
      sobrantesPendientes: 0,
    };
    r.codigos += 1;
    r.existencia += c.existencia;
    r.contado += c.contado;
    r.faltantes += c.faltante;
    r.sobrantes += c.sobrante;
    r.sobrantesConfirmados += c.sobrantesConfirmados;
    r.sobrantesPendientes += c.sobrantesPendientes;
    if (c.faltante > 0 || c.sobrante > 0) r.codigosAfectados += 1;
    if (!r.descripcion && c.descripcion) r.descripcion = c.descripcion;
    porReferenciaMap.set(c.referencia, r);
  }

  const porReferencia = [...porReferenciaMap.values()]
    .filter((r) => r.faltantes > 0 || r.sobrantes > 0)
    .map((r) => {
      let estado = "OK";
      if (r.faltantes > 0 && r.sobrantes > 0) estado = "DIFERENCIAS MIXTAS";
      else if (r.faltantes > 0) estado = "FALTANTE";
      else if (r.sobrantes > 0) estado = "SOBRANTE";
      return { ...r, diferenciaNeta: r.contado - r.existencia, estado };
    })
    .sort((a, b) => a.referencia.localeCompare(b.referencia));

  const detalleZonas = zonas.map((z) => ({
    id: z.id,
    numero: z.numero,
    nombre: z.nombre || "",
    tipo: z.tipo,
    activa: z.activa,
    estado: estadoZona(z, inv.fechaInventario, inv.id),
    sesionesActivas: (z.sesiones || []).filter((s) => s.estado === "ACTIVA").length,
  }));
  const zonasResumen = {
    terminadas: detalleZonas.filter((z) => z.estado === "TERMINADA").length,
    pendientes: detalleZonas.filter((z) => z.estado === "PENDIENTE").length,
    enConteo: detalleZonas.filter((z) => z.estado === "EN CONTEO").length,
    sesionesActivas: sesionesActivas,
    detalle: detalleZonas,
  };

  const codigosAfectados = porCodigo.filter((c) => c.faltante > 0 || c.sobrante > 0).length;
  const novedadesPendientes = {
    naSinIdentificar: naSinIdentificarCount,
    unidadesNaSinIdentificar,
    sobrantesPendientes,
    zonasPendientes: zonasResumen.pendientes,
    sesionesActivas,
    confirmacionesInconsistentes: advertencias.length,
  };

  return {
    tienda: inv.local,
    inventario: {
      id: inv.id,
      nombre: inv.nombre,
      fechaInventario: inv.fechaInventario,
      estado: inv.estado,
      fechaCierre: inv.fechaCierre || null,
      cerradoPorId: inv.cerradoPorId || null,
      cerradoPor: inv.cerradoPor || null,
      creadoPor: inv.creadoPor,
    },
    generadoEn: new Date().toISOString(),
    resumen: {
      unidadesMaestra,
      unidadesEscaneadas,
      faltantes,
      sobrantes,
      sobrantesConfirmados,
      sobrantesPendientes,
      diferenciaNeta: unidadesEscaneadas - unidadesMaestra,
      referenciasAfectadas: porReferencia.length,
      codigosAfectados,
      naIdentificados,
      naSinIdentificar: naSinIdentificarCount,
      unidadesNaIdentificados,
      unidadesNaSinIdentificar,
    },
    porReferencia,
    porCodigo,
    zonas: zonasResumen,
    advertencias,
    novedadesPendientes,
  };
}

export async function vistaPreviaCierre(usuario, localIdParam) {
  const localId = Number(localIdParam);
  if (usuario?.rol !== "ADMINISTRADORA") throw errorDeEstado("Sin permisos.", 403);
  if (!Number.isInteger(localId) || localId <= 0) throw errorDeEstado("localId invalido.", 400);
  const local = await prisma.local.findUnique({ where: { id: localId }, select: { id: true, nombre: true } });
  if (!local) throw errorDeEstado("Local no encontrado.", 404);
  const inv = await prisma.inventario.findFirst({
    where: { estado: "ACTIVO", localId },
    orderBy: { fechaInventario: "desc" },
    select: { id: true },
  });
  if (!inv) throw errorDeEstado("No hay inventario activo en esta tienda.", 404);
  const datos = await construirInformeCierre(prisma, inv.id);
  const pendientes = datos.novedadesPendientes;
  const bloqueos = [];
  if (pendientes.sesionesActivas > 0) bloqueos.push("Existen sesiones de conteo activas.");
  if (pendientes.confirmacionesInconsistentes > 0) bloqueos.push("Existen confirmaciones de sobrantes inconsistentes.");
  return {
    ...datos,
    puedeFinalizar: bloqueos.length === 0,
    bloqueos,
    requiereConfirmacionNovedades:
      pendientes.naSinIdentificar > 0 ||
      pendientes.sobrantesPendientes > 0 ||
      pendientes.zonasPendientes > 0,
  };
}

// Cierre definitivo: transaccional, atómico y protegido por bloqueo de fila.
// El snapshot se construye DESPUÉS de marcar el estado, fecha y responsable,
// dentro de la misma transacción, para que el historial sea exacto.
export async function finalizarInventario(usuario, inventarioIdParam, localIdParam, forzarNovedades = false) {
  if (usuario?.rol !== "ADMINISTRADORA") throw errorDeEstado("Sin permisos.", 403);
  const inventarioId = Number(inventarioIdParam);
  const localId = Number(localIdParam);
  if (!Number.isInteger(inventarioId) || inventarioId <= 0) throw errorDeEstado("inventarioId invalido.", 400);
  if (!Number.isInteger(localId) || localId <= 0) throw errorDeEstado("localId invalido.", 400);

  const resultado = await prisma.$transaction(async (tx) => {
    // 1. Bloqueo determinista de todos los inventarios del local + validaciones,
    //    todo dentro de la transacción. Así una activación, reinicio o actualización
    //    de maestra concurrente no puede ejecutarse durante el cierre.
    const filasLocal = await bloquearInventariosDelLocal(tx, localId);
    const invBloqueado = filasLocal.find((f) => f.id === inventarioId);
    if (!invBloqueado) throw errorDeEstado("El inventario no pertenece a la tienda seleccionada.", 403);
    if (invBloqueado.estado !== "ACTIVO") {
      throw errorDeEstado("El inventario no está activo o ya fue cerrado.", 409);
    }

    const existente = await tx.informeCierre.findUnique({ where: { inventarioId } });
    if (existente) throw errorDeEstado("Este inventario ya tiene un cierre formal.", 409);

    const activoActual = await tx.inventario.findFirst({
      where: { estado: "ACTIVO", localId },
      orderBy: { fechaInventario: "desc" },
      select: { id: true },
    });
    if (!activoActual || activoActual.id !== inventarioId) {
      throw errorDeEstado("El inventario ya no es el activo de la tienda.", 409);
    }

    const sesiones = await tx.sesionZona.count({
      where: { estado: "ACTIVA", zona: filtroZonasDelInventario(inventarioId, localId) },
    });
    if (sesiones > 0) {
      throw errorDeEstado("Hay sesiones de conteo activas. Finalízalas antes de cerrar.", 409);
    }

    // 2. Validar inconsistencias y novedades pendientes sobre datos actuales.
    const pre = await construirInformeCierre(tx, inventarioId);
    if (pre.advertencias.length > 0) {
      throw errorDeEstado("Hay confirmaciones de sobrantes inconsistentes. Revísalas en el comparativo antes de cerrar.", 409);
    }
    const pen = pre.novedadesPendientes;
    if (!forzarNovedades && (pen.naSinIdentificar > 0 || pen.sobrantesPendientes > 0 || pen.zonasPendientes > 0)) {
      throw errorDeEstado("Existen novedades pendientes de revisión. Confirma expresamente para cerrar con pendientes.", 409, { requiereConfirmacionNovedades: true });
    }

    // 3. Una única fecha definitiva y el administrador autenticado real.
    const fechaCierre = new Date();
    const responsable = await tx.usuario.findUnique({
      where: { id: usuario.id },
      select: { id: true, nombre: true },
    });
    if (!responsable) throw errorDeEstado("Usuario responsable no encontrado.", 404);

    // 4. Actualizar inventario ANTES de construir el snapshot definitivo.
    const upd = await tx.inventario.updateMany({
      where: { id: inventarioId, estado: "ACTIVO" },
      data: { estado: "CERRADO", fechaCierre, cerradoPorId: responsable.id },
    });
    if (upd.count !== 1) throw errorDeEstado("El inventario cambió de estado durante el cierre.", 409);

    // 5. Snapshot con estado CERRADO, fecha, responsable y fecha original.
    const datos = await construirInformeCierre(tx, inventarioId);
    datos.generadoEn = fechaCierre.toISOString();
    datos.inventario.fechaCierre = fechaCierre.toISOString();
    datos.inventario.estado = "CERRADO";
    datos.inventario.cerradoPorId = responsable.id;
    datos.inventario.cerradoPor = responsable;

    // 6. Guardar informe y actualizar inventario de forma atómica.
    const informe = await tx.informeCierre.create({
      data: {
        inventarioId,
        localId: invBloqueado.localId,
        cerradoPorId: responsable.id,
        generadoEn: fechaCierre,
        datos,
      },
    });
    return informe;
  });

  invalidarInventarioCache(localId);
  emitirLocal(localId, {
    type: "inventario_cerrado",
    tipo: "inventario_cerrado",
    inventarioId,
    localId,
  });
  return {
    ok: true,
    inventarioId,
    informeId: resultado.id,
    cerradoEn: resultado.generadoEn,
    cerradoPor: usuario.nombre,
  };
}

export async function obtenerInformeCierre(inventarioIdParam) {
  const inventarioId = Number(inventarioIdParam);
  if (!Number.isInteger(inventarioId) || inventarioId <= 0) throw errorDeEstado("inventarioId invalido.", 400);
  const informe = await prisma.informeCierre.findUnique({ where: { inventarioId } });
  if (!informe) throw errorDeEstado("Este inventario no tiene informe de cierre formal.", 404);
  return {
    informeId: informe.id,
    inventarioId: informe.inventarioId,
    localId: informe.localId,
    cerradoPorId: informe.cerradoPorId,
    generadoEn: informe.generadoEn,
    datos: informe.datos,
  };
}

export async function tieneCierreFormal(client, inventarioId) {
  return !!(await client.informeCierre.findUnique({ where: { inventarioId }, select: { id: true } }));
}

// Genera el comparativo Excel definitivo: conserva íntegramente el generador
// original y agrega al final las 4 hojas construidas desde el snapshot guardado.
export async function generarReporteDefinitivo(id) {
  const base = await generarReporteExcel(id);
  const informe = await prisma.informeCierre.findUnique({ where: { inventarioId: id } });
  if (!informe) return base;

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(base.buffer);
  const datos = informe.datos;
  agregarHojasCierre(wb, datos, informe);
  const buffer = await wb.xlsx.writeBuffer();
  return {
    nombre: base.nombre.replace(/\.xlsx$/i, "-definitivo.xlsx"),
    buffer: Buffer.from(buffer),
  };
}

function agregarHojasCierre(wb, datos, informe) {
  const encabezado = (hoja, columnas) => {
    const fila = hoja.addRow(columnas);
    fila.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    fila.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
    fila.alignment = { vertical: "middle", wrapText: true };
    hoja.height = 26;
    hoja.views = [{ state: "frozen", ySplit: 1 }];
    hoja.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columnas.length } };
    columnas.forEach((_, i) => { hoja.getColumn(i + 1).width = 16; });
  };
  const estiloCantidad = (celda, color) => {
    celda.alignment = { horizontal: "right" };
    if (color) celda.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } };
  };
  const ROJO = "FFFFC7CE";
  const NARANJA = "FFFFEB9C";
  const VERDE = "FFC6EFCE";

  // 1. Resumen de cierre
  const s1 = wb.addWorksheet("Resumen de cierre");
  s1.getColumn(1).width = 38;
  s1.getColumn(2).width = 46;
  const tit = s1.addRow(["RESUMEN DE CIERRE"]);
  tit.font = { bold: true, size: 14, color: { argb: "FF1F3864" } };
  const r = datos.resumen;
  const filas = [
    ["Tienda", datos.tienda.nombre],
    ["Inventario", `${datos.inventario.nombre} (ID ${datos.inventario.id})`],
    ["Fecha original del inventario", new Date(datos.inventario.fechaInventario).toLocaleString("es-CO")],
    ["Fecha y hora de cierre", new Date(informe.generadoEn || datos.inventario.fechaCierre).toLocaleString("es-CO")],
    ["Administrador responsable", datos.inventario.cerradoPor?.nombre || ""],
    ["Estado del inventario", datos.inventario.estado],
    ["Unidades en maestra", r.unidadesMaestra],
    ["Unidades escaneadas", r.unidadesEscaneadas],
    ["Diferencia neta", r.diferenciaNeta],
    ["Faltantes", r.faltantes],
    ["Sobrantes detectados", r.sobrantes],
    ["Sobrantes confirmados", r.sobrantesConfirmados],
    ["Sobrantes pendientes", r.sobrantesPendientes],
    ["Referencias afectadas", r.referenciasAfectadas],
    ["Códigos afectados", r.codigosAfectados],
    ["N/A identificados", `${r.naIdentificados} códigos · ${r.unidadesNaIdentificados} unidades`],
    ["N/A sin identificar", `${r.naSinIdentificar} códigos · ${r.unidadesNaSinIdentificar} unidades`],
    ["Zonas terminadas / pendientes / en conteo", `${datos.zonas.terminadas} / ${datos.zonas.pendientes} / ${datos.zonas.enConteo}`],
    ["Advertencias o novedades pendientes", [
      datos.advertencias.length ? `${datos.advertencias.length} confirmaciones inconsistentes` : "",
      r.naSinIdentificar ? `${r.naSinIdentificar} N/A sin identificar` : "",
      r.sobrantesPendientes ? `${r.sobrantesPendientes} sobrantes pendientes` : "",
    ].filter(Boolean).join(" · ") || "Ninguna"],
  ];
  for (const [k, v] of filas) {
    const f = s1.addRow([k, v]);
    f.getCell(1).font = { bold: true };
    if (typeof v === "number") f.getCell(2).alignment = { horizontal: "right" };
  }

  // 2. Por referencia (totales calculados solo desde las referencias mostradas)
  const s2 = wb.addWorksheet("Por referencia");
  encabezado(s2, ["Referencia", "Descripción", "Códigos asociados", "Códigos afectados", "Existencia", "Conteo físico",
    "Unidades faltantes", "Unidades sobrantes", "Sobrantes confirmados", "Sobrantes pendientes", "Diferencia neta", "Estado"]);
  s2.getColumn(2).width = 34;
  const tot = { codigos: 0, afectados: 0, existencia: 0, contado: 0, faltantes: 0, sobrantes: 0, confirmados: 0, pendientes: 0 };
  for (const x of datos.porReferencia) {
    const f = s2.addRow([x.referencia, x.descripcion, x.codigos, x.codigosAfectados, x.existencia, x.contado,
      x.faltantes, x.sobrantes, x.sobrantesConfirmados, x.sobrantesPendientes, x.diferenciaNeta, x.estado]);
    for (let c = 3; c <= 11; c++) f.getCell(c).numFmt = "0";
    if (x.faltantes) estiloCantidad(f.getCell(7), ROJO);
    if (x.sobrantes) estiloCantidad(f.getCell(8), NARANJA);
    if (x.sobrantesConfirmados) estiloCantidad(f.getCell(9), VERDE);
    tot.codigos += x.codigos;
    tot.afectados += x.codigosAfectados;
    tot.existencia += x.existencia;
    tot.contado += x.contado;
    tot.faltantes += x.faltantes;
    tot.sobrantes += x.sobrantes;
    tot.confirmados += x.sobrantesConfirmados;
    tot.pendientes += x.sobrantesPendientes;
  }
  const totRef = s2.addRow(["TOTAL DE REFERENCIAS AFECTADAS", "", tot.codigos, tot.afectados, tot.existencia, tot.contado,
    tot.faltantes, tot.sobrantes, tot.confirmados, tot.pendientes, tot.contado - tot.existencia, ""]);
  totRef.font = { bold: true };

  // 3. Faltantes
  const s3 = wb.addWorksheet("Faltantes");
  encabezado(s3, ["Código de barras", "Referencia", "Descripción", "Item", "Talla", "Color", "Género",
    "Estilo", "Subgrupo", "Existencia en maestra", "Conteo físico", "Cantidad faltante", "Zonas con lecturas"]);
  s3.getColumn(1).width = 22;
  s3.getColumn(3).width = 34;
  s3.getColumn(13).width = 24;
  let totalFalt = 0;
  for (const x of datos.porCodigo.filter((c) => c.faltante > 0)) {
    const f = s3.addRow([x.codigoBarras, x.referencia, x.descripcion, x.item, x.detalle1, x.detalle2,
      x.genero, x.estilo, x.subGrupo, x.existencia, x.contado, x.faltante, x.zonas]);
    f.getCell(1).numFmt = "@";
    for (let c = 10; c <= 12; c++) f.getCell(c).numFmt = "0";
    estiloCantidad(f.getCell(12), ROJO);
    totalFalt += x.faltante;
  }
  const tf = s3.addRow(["TOTAL", "", "", "", "", "", "", "", "", "", "", totalFalt, ""]);
  tf.font = { bold: true };

  // 4. Sobrantes
  const s4 = wb.addWorksheet("Sobrantes");
  encabezado(s4, ["Código de barras", "Referencia", "Descripción", "Item", "Talla", "Color", "Género",
    "Estilo", "Subgrupo", "Existencia en maestra", "Conteo físico", "Sobrante detectado",
    "Sobrante confirmado", "Sobrante pendiente", "Estado de identificación", "Zonas donde se escaneó"]);
  s4.getColumn(1).width = 22;
  s4.getColumn(3).width = 34;
  s4.getColumn(16).width = 24;
  let totalSobr = 0, totalConf = 0, totalPend = 0;
  for (const x of datos.porCodigo.filter((c) => c.sobrante > 0)) {
    const f = s4.addRow([x.codigoBarras, x.referencia, x.descripcion, x.item, x.detalle1, x.detalle2,
      x.genero, x.estilo, x.subGrupo, x.existencia, x.contado, x.sobrante,
      x.sobrantesConfirmados, x.sobrantesPendientes, x.estadoIdentificacion, x.zonas]);
    f.getCell(1).numFmt = "@";
    for (let c = 10; c <= 14; c++) f.getCell(c).numFmt = "0";
    estiloCantidad(f.getCell(12), NARANJA);
    if (x.sobrantesConfirmados) estiloCantidad(f.getCell(13), VERDE);
    totalSobr += x.sobrante;
    totalConf += x.sobrantesConfirmados;
    totalPend += x.sobrantesPendientes;
  }
  const ts = s4.addRow(["TOTAL", "", "", "", "", "", "", "", "", "", "", totalSobr, totalConf, totalPend, "", ""]);
  ts.font = { bold: true };
}
