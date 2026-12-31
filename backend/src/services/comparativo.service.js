import { prisma } from "../lib/prisma.js";

// Comparativo producto a producto en una sola consulta.
// Evita los dos problemas que hacían lento el reporte con Prisma:
//   1) cargar todos los escaneos con un IN (…miles de ids…)
//   2) ordenar por una columna de una tabla relacionada (JOIN + filesort)
// Incluye también los códigos desconocidos (#N/A): escaneos de códigos que
// no existen en la maestra del inventario (almacenados en EscaneoNovedad).
export async function comparativoDeInventario(inventarioId, client = prisma) {
  const conocidos = await client.$queryRaw`
    SELECT p.codigoBarras AS codigoBarras,
           CASE WHEN ip.descriptoresCargados THEN ip.item
                ELSE p.item END AS item,
           CASE WHEN ip.descriptoresCargados THEN ip.descripcion
                ELSE p.descripcion END AS descripcion,
           CASE WHEN ip.descriptoresCargados THEN ip.genero
                ELSE p.genero END AS genero,
           CASE WHEN ip.descriptoresCargados THEN ip.estilo
                ELSE p.estilo END AS estilo,
           CASE WHEN ip.descriptoresCargados THEN ip.subGrupo
                ELSE p.subGrupo END AS subGrupo,
           CASE WHEN ip.descriptoresCargados
                THEN COALESCE(NULLIF(ip.referencia,''), NULLIF(ip.item,''), NULLIF(ip.estilo,''), '')
                ELSE COALESCE(NULLIF(p.referencia,''), NULLIF(p.item,''), NULLIF(p.estilo,''), '')
           END AS referencia,
           CASE WHEN ip.descriptoresCargados THEN ip.detalle1
                ELSE p.detalle1 END AS detalle1,
           CASE WHEN ip.descriptoresCargados THEN ip.detalle2
                ELSE p.detalle2 END AS detalle2,
           ip.existenciaInicial AS existenciaInicial,
           CAST((SELECT COALESCE(SUM(e.cantidad), 0)
                 FROM Escaneo e
                 WHERE e.inventarioProductoId = ip.id) AS SIGNED) AS contado,
           0 AS esDesconocido
    FROM InventarioProducto ip
    JOIN Producto p ON p.id = ip.productoId
    WHERE ip.inventarioId = ${inventarioId}
    ORDER BY p.codigoBarras ASC
  `;
  // Códigos desconocidos: distintos codigoLeido en EscaneoNovedad que NO están
  // en la maestra de este inventario. Se enriquecen con el catálogo global si
  // el código existe allí (solo para mostrar descripción, sin inventar atributos).
  const desconocidosRaw = await client.$queryRaw`
    SELECT n.codigoLeido AS codigoBarras,
           COALESCE(p.item, '') AS item,
           COALESCE(p.descripcion, '') AS descripcion,
           COALESCE(p.genero, '') AS genero,
           COALESCE(p.estilo, '') AS estilo,
           '' AS referencia,
           COALESCE(p.detalle1, '') AS detalle1,
           COALESCE(p.detalle2, '') AS detalle2,
           COALESCE(p.subGrupo, '') AS subGrupo,
           0 AS existenciaInicial,
           CAST(COUNT(*) AS SIGNED) AS contado,
           1 AS esDesconocido
    FROM EscaneoNovedad n
    LEFT JOIN Producto p ON p.codigoBarras = n.codigoLeido
    WHERE n.inventarioId = ${inventarioId}
      AND n.codigoLeido NOT IN (SELECT p2.codigoBarras
                                FROM InventarioProducto ip2
                                JOIN Producto p2 ON p2.id = ip2.productoId
                                WHERE ip2.inventarioId = ${inventarioId})
    GROUP BY n.codigoLeido, p.item, p.descripcion, p.genero, p.estilo, p.detalle1, p.detalle2, p.subGrupo
    ORDER BY n.codigoLeido ASC
  `;
  const ids = await client.identificacionCodigo.findMany({ where: { inventarioId } });
  const idMap = new Map(ids.map((i) => [i.codigoBarras, i]));
  const desconocidos = desconocidosRaw.map((r) => {
    const id = idMap.get(r.codigoBarras);
    if (!id) return { ...r, identificado: false, identificacion: null };
    return {
      ...r,
      item: id.item != null ? id.item : (r.item || ""),
      descripcion: id.descripcion != null ? id.descripcion : (r.descripcion || ""),
      genero: id.genero != null ? id.genero : (r.genero || ""),
      estilo: id.estilo != null ? id.estilo : (r.estilo || ""),
      detalle1: id.detalle1 != null ? id.detalle1 : (r.detalle1 || ""),
      detalle2: id.detalle2 != null ? id.detalle2 : (r.detalle2 || ""),
      subGrupo: id.subGrupo != null ? id.subGrupo : (r.subGrupo || ""),
      referencia: id.referencia != null ? id.referencia : (r.referencia || ""),
      esDesconocido: 1,
      identificado: true,
      identificacion: {
        referencia: id.referencia,
        descripcion: id.descripcion,
        item: id.item,
        genero: id.genero,
        estilo: id.estilo,
        detalle1: id.detalle1,
        detalle2: id.detalle2,
        subGrupo: id.subGrupo,
        codigoFuente: id.codigoFuente,
        modalidad: id.modalidad,
        identificadoPor: id.identificadoPor,
        identificadoEn: id.identificadoEn,
        modificadoEn: id.modificadoEn,
      },
    };
  });
  return [...conocidos, ...desconocidos].map((r) => ({
    ...r,
    esDesconocido: Number(r.esDesconocido) === 1,
    identificado: !!r.identificado,
  }));
}

// Clasifica el resultado de un producto frente al maestro.
// Los productos con stock 0 en el maestro no se consideran "sin conteo": si no
// se escanean se dan por OK (0 = 0) y solo cuentan como sobrante si aparecen.
// Así el conteo y las diferencias se basan en la cantidad que sí existe.
export function estadoDeProducto(contado, existencia) {
  const stockMaestro = Number(existencia) || 0;
  if (stockMaestro === 0) {
    return contado > 0 ? "SOBRANTE" : "OK";
  }
  if (contado === 0) return "SIN CONTEO";
  if (contado < existencia) return "FALTANTE";
  if (contado > existencia) return "SOBRANTE";
  return "OK";
}

// Consolida todas las lecturas (todos los usuarios y zonas) y arma el resumen.
export function resumirComparativo(filas) {
  let unidadesMaestro = 0;
  let unidadesContadas = 0;
  let faltantes = 0;
  let sobrantes = 0;
  let sinConteo = 0;
  let ok = 0;
  let conConteo = 0;
  let sinIdentificar = 0;
  const productos = filas.map((f) => {
    const existencia = Number(f.existenciaInicial) || 0;
    const contado = Number(f.contado) || 0;
    const diferencia = contado - existencia;
    const esDesconocido = Number(f.esDesconocido) === 1;
    const identificado = !!f.identificado;
    const estado = estadoDeProducto(contado, existencia);
    if (contado > 0) conConteo++;
    if (estado === 'FALTANTE') faltantes++;
    else if (estado === 'SOBRANTE') sobrantes++;
    else if (estado === 'SIN CONTEO') sinConteo++;
    else if (estado === 'SIN IDENTIFICAR') sinIdentificar++;
    else ok++;
    unidadesMaestro += existencia;
    unidadesContadas += contado;
    return {
      codigoBarras: f.codigoBarras,
      item: f.item || "",
      descripcion: f.descripcion || "",
      genero: f.genero || "",
      estilo: f.estilo || "",
      referencia: f.referencia || "",
      detalle1: f.detalle1 || "",
      detalle2: f.detalle2 || "",
      existencia,
      contado,
      diferencia,
      estado,
      esDesconocido,
      identificado,
      identificacion: f.identificacion || null,
    };
  });
  return {
    productos,
    resumen: {
      productosMaestro: productos.length,
      productosConConteo: conConteo,
      unidadesMaestro,
      unidadesContadas,
      faltantes,
      sobrantes,
      sinConteo,
      ok,
      sinIdentificar,
    },
  };
}

// Comparativo agrupado por referencia tal cual viene en el maestro.
// El contado se calcula con subconsulta (como el comparativo por código) para NO
// multiplicar la existencia del maestro por cada lectura. Antes se usaba un
// LEFT JOIN Escaneo y SUM(ip.existenciaInicial), que inflaba la existencia
// (un producto con 4 lecturas contaba su existencia 4 veces).
// Incluye los códigos desconocidos (#N/A) como filas individuales, usando el
// código de barras como clave estable (no se agrupan bajo una referencia ficticia).
export async function comparativoPorReferencia(inventarioId) {
  const conocidos = await prisma.$queryRaw`
    SELECT ref                            AS referencia,
           MAX(descripcion)               AS descripcion,
           MAX(estilo)                    AS estilo,
           COUNT(*)                       AS productos,
           CAST(SUM(existencia) AS SIGNED) AS existenciaInicial,
           CAST(SUM(contado)   AS SIGNED) AS contado
    FROM (
      SELECT CASE WHEN ip.descriptoresCargados
                  THEN TRIM(COALESCE(NULLIF(ip.referencia,''), NULLIF(ip.item,''), NULLIF(ip.estilo,''), 'SIN REFERENCIA'))
                  ELSE TRIM(COALESCE(NULLIF(p.referencia,''), NULLIF(p.item,''), NULLIF(p.estilo,''), 'SIN REFERENCIA'))
             END AS ref,
             CASE WHEN ip.descriptoresCargados THEN ip.descripcion
                  ELSE p.descripcion END AS descripcion,
             CASE WHEN ip.descriptoresCargados THEN ip.estilo
                  ELSE p.estilo END AS estilo,
             ip.existenciaInicial AS existencia,
             (SELECT COALESCE(SUM(e.cantidad), 0)
              FROM Escaneo e
              WHERE e.inventarioProductoId = ip.id) AS contado
      FROM InventarioProducto ip
      JOIN Producto p ON p.id = ip.productoId
      WHERE ip.inventarioId = ${inventarioId}
    ) t
    GROUP BY ref
    ORDER BY ref ASC
  `;
  // Códigos desconocidos: cada uno es su propia "referencia" (clave = código).
  const desconocidos = await prisma.$queryRaw`
    SELECT COALESCE(NULLIF(ic.referencia, ''), n.codigoLeido) AS referencia,
           COALESCE(MAX(ic.descripcion), MAX(p.descripcion), '') AS descripcion,
           COALESCE(MAX(ic.estilo), MAX(p.estilo), '') AS estilo,
           COUNT(DISTINCT n.codigoLeido) AS productos,
           0 AS existenciaInicial,
           CAST(COUNT(*) AS SIGNED) AS contado
    FROM EscaneoNovedad n
    LEFT JOIN Producto p ON p.codigoBarras = n.codigoLeido
    LEFT JOIN IdentificacionCodigo ic ON ic.codigoBarras = n.codigoLeido AND ic.inventarioId = n.inventarioId
    WHERE n.inventarioId = ${inventarioId}
      AND n.codigoLeido NOT IN (SELECT p2.codigoBarras
                                FROM InventarioProducto ip2
                                JOIN Producto p2 ON p2.id = ip2.productoId
                                WHERE ip2.inventarioId = ${inventarioId})
    GROUP BY COALESCE(NULLIF(ic.referencia, ''), n.codigoLeido)
    ORDER BY referencia ASC
  `;
  return [...conocidos, ...desconocidos];
}

// Resumir filas agrupadas por referencia
export function resumirComparativoPorReferencia(filasRef, productosPorCodigo = []) {
  // Agrupar faltantes/sobrantes reales por referencia a partir de los códigos
  // individuales. Así un sobrante en un código no oculta un faltante en otro.
  const porRef = new Map();
  for (const p of productosPorCodigo || []) {
    const ref = p.esDesconocido
      ? ((p.identificacion?.referencia || p.referencia || '').trim() || (p.codigoBarras || 'SIN REFERENCIA'))
      : ((p.referencia || p.item || p.estilo || 'SIN REFERENCIA').trim() || 'SIN REFERENCIA');
    const cur = porRef.get(ref) || { faltantes: 0, sobrantes: 0, codigosConDiferencia: 0, codigosFaltantes: 0, codigosSobrantes: 0, codigosOk: 0, totalCodigos: 0, tieneOriginal: false, tieneDesconocido: false, tieneIdentificado: false, tieneSinIdentificar: false };
    cur.tieneOriginal = cur.tieneOriginal || !p.esDesconocido;
    cur.tieneDesconocido = cur.tieneDesconocido || !!p.esDesconocido;
    cur.tieneIdentificado = cur.tieneIdentificado || !!(p.esDesconocido && p.identificado);
    cur.tieneSinIdentificar = cur.tieneSinIdentificar || !!(p.esDesconocido && !p.identificado);
    const falt = Math.max((Number(p.existencia) || 0) - (Number(p.contado) || 0), 0);
    const sobr = Math.max((Number(p.contado) || 0) - (Number(p.existencia) || 0), 0);
    cur.faltantes += falt;
    cur.sobrantes += sobr;
    cur.totalCodigos += 1;
    if (falt > 0 || sobr > 0) cur.codigosConDiferencia += 1;
    if (falt > 0) cur.codigosFaltantes += 1;
    if (sobr > 0) cur.codigosSobrantes += 1;
    if (falt === 0 && sobr === 0) cur.codigosOk += 1;
    porRef.set(ref, cur);
  }

  // Consolidar filas de referencia duplicadas (códigos originales + N/A identificados
  // con la misma referencia) en una única fila por referencia.
  const filasConsolidadas = new Map();
  for (const f of filasRef || []) {
    const clave = String(f.referencia || 'SIN REFERENCIA').trim() || 'SIN REFERENCIA';
    const actual = filasConsolidadas.get(clave);
    if (!actual) {
      filasConsolidadas.set(clave, { ...f, referencia: clave, productos: Number(f.productos) || 0, existenciaInicial: Number(f.existenciaInicial) || 0, contado: Number(f.contado) || 0 });
    } else {
      actual.productos += Number(f.productos) || 0;
      actual.existenciaInicial += Number(f.existenciaInicial) || 0;
      actual.contado += Number(f.contado) || 0;
      if (!actual.descripcion && f.descripcion) actual.descripcion = f.descripcion;
      if (!actual.estilo && f.estilo) actual.estilo = f.estilo;
    }
  }

  let unidadesMaestro = 0, unidadesContadas = 0, faltantes = 0, sobrantes = 0, sinConteo = 0, ok = 0, conConteo = 0, mixtas = 0, sinIdentificar = 0;

  const productosPorReferencia = Array.from(filasConsolidadas.values()).map((f) => {
    const existencia = Number(f.existenciaInicial) || 0;
    const contado = Number(f.contado) || 0;
    const diferencia = contado - existencia;
    const info = porRef.get((f.referencia || '').trim()) || { faltantes: 0, sobrantes: 0, codigosConDiferencia: 0, codigosFaltantes: 0, codigosSobrantes: 0, codigosOk: 0, totalCodigos: 0 };
    // Si no hay info por código (sin productos), calcular del agregado.
    const falt = info.totalCodigos > 0 ? info.faltantes : Math.max(existencia - contado, 0);
    const sobr = info.totalCodigos > 0 ? info.sobrantes : Math.max(contado - existencia, 0);
    const stockMaestro = existencia;
    let estado;
    if (stockMaestro === 0) {
      estado = contado > 0 ? 'SOBRANTE' : 'OK';
    } else if (contado === 0) {
      estado = 'SIN CONTEO';
    } else if (falt > 0 && sobr > 0) {
      estado = 'DIFERENCIAS MIXTAS';
    } else if (falt > 0) {
      estado = 'FALTANTE';
    } else if (sobr > 0) {
      estado = 'SOBRANTE';
    } else {
      estado = 'OK';
    }
    if (contado > 0) conConteo++;
    if (estado === 'FALTANTE') faltantes++;
    else if (estado === 'SOBRANTE') sobrantes++;
    else if (estado === 'SIN CONTEO') sinConteo++;
    else if (estado === 'DIFERENCIAS MIXTAS') mixtas++;
    else if (estado === 'SIN IDENTIFICAR') sinIdentificar++;
    else ok++;
    unidadesMaestro += existencia;
    unidadesContadas += contado;
    return {
      referencia: f.referencia || '',
      descripcion: f.descripcion || '',
      estilo: f.estilo || '',
      productos: Number(f.productos) || 0,
      existencia,
      contado,
      diferencia,
      estado,
      faltantes: falt,
      sobrantes: sobr,
      codigosConDiferencia: info.codigosConDiferencia,
      codigosFaltantes: info.codigosFaltantes,
      codigosSobrantes: info.codigosSobrantes,
      codigosOk: info.codigosOk,
      esDesconocido: !!info.tieneDesconocido && !info.tieneOriginal,
      identificado: !!info.tieneIdentificado,
      tieneIdentificado: !!info.tieneIdentificado,
      tieneSinIdentificar: !!info.tieneSinIdentificar,
    };
  });

  return {
    productosPorReferencia,
    resumenPorReferencia: {
      productosMaestro: productosPorReferencia.length,
      productosConConteo: conConteo,
      unidadesMaestro,
      unidadesContadas,
      faltantes,
      sobrantes,
      sinConteo,
      ok,
      mixtas,
      sinIdentificar,
    },
  };
}

// Cruce referencia x zona: en qué zonas se contó cada referencia y cuántas
// unidades en cada una. Usa la misma clave de referencia que el comparativo.
export async function conteoReferenciaPorZona(inventarioId) {
  const conocidos = await prisma.$queryRaw`
    SELECT
      CASE WHEN ip.descriptoresCargados
           THEN TRIM(COALESCE(NULLIF(ip.referencia,''), NULLIF(ip.item,''), NULLIF(ip.estilo,''), 'SIN REFERENCIA'))
           ELSE TRIM(COALESCE(NULLIF(p.referencia,''), NULLIF(p.item,''), NULLIF(p.estilo,''), 'SIN REFERENCIA'))
      END AS ref,
      z.id     AS zonaId,
      z.numero AS zonaNumero,
      CAST(COALESCE(SUM(e.cantidad), 0) AS SIGNED) AS contado
    FROM Escaneo e
    JOIN InventarioProducto ip ON ip.id = e.inventarioProductoId
    JOIN Producto p ON p.id = ip.productoId
    JOIN Zona z ON z.id = e.zonaId
    WHERE e.inventarioId = ${inventarioId}
    GROUP BY ref, z.id, z.numero
    ORDER BY z.numero ASC
  `;
  const desconocidos = await prisma.$queryRaw`
    SELECT COALESCE(NULLIF(ic.referencia, ''), n.codigoLeido) AS ref,
           z.id     AS zonaId,
           z.numero AS zonaNumero,
           CAST(COUNT(*) AS SIGNED) AS contado
    FROM EscaneoNovedad n
    JOIN Zona z ON z.id = n.zonaId
    LEFT JOIN IdentificacionCodigo ic ON ic.codigoBarras = n.codigoLeido AND ic.inventarioId = n.inventarioId
    WHERE n.inventarioId = ${inventarioId}
      AND n.codigoLeido NOT IN (SELECT p2.codigoBarras
                                FROM InventarioProducto ip2
                                JOIN Producto p2 ON p2.id = ip2.productoId
                                WHERE ip2.inventarioId = ${inventarioId})
    GROUP BY ref, z.id, z.numero
    ORDER BY z.numero ASC
  `;
  // Consolidar por (referencia, zona) sumando normales + N/A identificadas.
  const cons = new Map();
  for (const r of [...conocidos, ...desconocidos]) {
    const clave = `${String(r.ref || 'SIN REFERENCIA').trim()}|${r.zonaId}`;
    const actual = cons.get(clave);
    if (!actual) cons.set(clave, { ...r, contado: Number(r.contado) || 0 });
    else actual.contado += Number(r.contado) || 0;
  }
  return Array.from(cons.values());
}

// Versión ampliada para el Excel: incluye nombre de zona y descripción/estilo
// de la referencia.
export async function detalleReferenciaPorZona(inventarioId) {
  const conocidos = await prisma.$queryRaw`
    SELECT
      CASE WHEN ip.descriptoresCargados
           THEN TRIM(COALESCE(NULLIF(ip.referencia,''), NULLIF(ip.item,''), NULLIF(ip.estilo,''), 'SIN REFERENCIA'))
           ELSE TRIM(COALESCE(NULLIF(p.referencia,''), NULLIF(p.item,''), NULLIF(p.estilo,''), 'SIN REFERENCIA'))
      END AS ref,
      MAX(CASE WHEN ip.descriptoresCargados THEN ip.descripcion
               ELSE p.descripcion END) AS descripcion,
      MAX(CASE WHEN ip.descriptoresCargados THEN ip.estilo
               ELSE p.estilo END) AS estilo,
      z.id AS zonaId,
      z.numero AS zonaNumero,
      z.nombre AS zonaNombre,
      CAST(COALESCE(SUM(e.cantidad), 0) AS SIGNED) AS contado
    FROM Escaneo e
    JOIN InventarioProducto ip ON ip.id = e.inventarioProductoId
    JOIN Producto p ON p.id = ip.productoId
    JOIN Zona z ON z.id = e.zonaId
    WHERE e.inventarioId = ${inventarioId}
    GROUP BY ref, z.id, z.numero, z.nombre
    ORDER BY ref ASC, z.numero ASC
  `;
  const desconocidos = await prisma.$queryRaw`
    SELECT COALESCE(NULLIF(ic.referencia, ''), n.codigoLeido) AS ref,
           COALESCE(MAX(ic.descripcion), MAX(p.descripcion), '') AS descripcion,
           COALESCE(MAX(ic.estilo), MAX(p.estilo), '') AS estilo,
           z.id AS zonaId,
           z.numero AS zonaNumero,
           z.nombre AS zonaNombre,
           CAST(COUNT(*) AS SIGNED) AS contado
    FROM EscaneoNovedad n
    JOIN Zona z ON z.id = n.zonaId
    LEFT JOIN IdentificacionCodigo ic ON ic.codigoBarras = n.codigoLeido AND ic.inventarioId = n.inventarioId
    LEFT JOIN Producto p ON p.codigoBarras = n.codigoLeido
    WHERE n.inventarioId = ${inventarioId}
      AND n.codigoLeido NOT IN (SELECT p2.codigoBarras
                                FROM InventarioProducto ip2
                                JOIN Producto p2 ON p2.id = ip2.productoId
                                WHERE ip2.inventarioId = ${inventarioId})
    GROUP BY ref, z.id, z.numero, z.nombre
    ORDER BY n.codigoLeido ASC, z.numero ASC
  `;
  return [...conocidos, ...desconocidos];
}
