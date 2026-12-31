import { prisma } from "../lib/prisma.js";
import { emitirLocal } from "../lib/realtime.js";
import { descriptoresDeInventarioProducto } from "../lib/descriptores.js";
import { bloquearInventario } from "../lib/inventarioLock.js";

// Caché del inventario activo por local. El inventario cambia muy pocas veces
// (solo cuando la administradora activa uno nuevo), así que guardarlo 30 s en
// memoria evita una consulta a la BD en cada escaneo.
const inventarioCache = new Map();
const TTL_INVENTARIO_MS = 30000;

async function obtenerInventarioActivo(localId) {
  const cached = inventarioCache.get(localId);
  if (cached && cached.expires > Date.now()) return cached.inventario;
  const inventario = await prisma.inventario.findFirst({
    where: { estado: "ACTIVO", localId },
    orderBy: { fechaInventario: "desc" },
  });
  inventarioCache.set(localId, { inventario, expires: Date.now() + TTL_INVENTARIO_MS });
  return inventario;
}

export function invalidarInventarioCache(localId) {
  if (localId) inventarioCache.delete(localId);
  else inventarioCache.clear();
}

async function identificacionesPorInventario(inventarioId) {
  try {
    const rows = await prisma.identificacionCodigo.findMany({ where: { inventarioId } });
    return new Map(rows.map((r) => [r.codigoBarras, r]));
  } catch {
    return new Map();
  }
}

function errorConEstado(mensaje, status, extra = {}) {
  const error = new Error(mensaje);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

// Fecha original de captura de una lectura offline (si es válida y pertenece
// al inventario). No se inventan fechas ni se aceptan fechas futuras.
function fechaDeCaptura(origen) {
  if (!origen?.fechaCaptura) return undefined;
  const fecha = new Date(origen.fechaCaptura);
  if (Number.isNaN(fecha.getTime())) throw errorConEstado("fechaCaptura inválida.", 400);
  if (fecha.getTime() > Date.now() + 5 * 60 * 1000) {
    throw errorConEstado("fechaCaptura no puede ser futura.", 400);
  }
  return fecha;
}

// Bloquea la fila del inventario y verifica dentro de la transacción que sigue
// ACTIVO antes de escribir la lectura. Evita que un escaneo en vuelo se registre
// después del cierre formal o en un inventario distinto que se active después.
async function conInventarioActivo(inventarioId, localId, operacion) {
  return prisma.$transaction(async (tx) => {
    const inv = await bloquearInventario(tx, inventarioId, {
      localId,
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "El inventario fue cerrado. No se pueden registrar nuevas lecturas.",
    });
    return operacion(tx, inv);
  });
}

export async function registrarEscaneo(usuario, codigoBarras, origen = null) {
  const sesion = await prisma.sesionZona.findFirst({
    where: { usuarioId: usuario.id, estado: "ACTIVA" },
    include: { zona: true },
    orderBy: { inicio: "desc" },
  });
  if (!sesion)
    throw errorConEstado("Primero debes seleccionar una zona.", 409);

  const inventario = await obtenerInventarioActivo(sesion.zona.localId);
  if (!inventario)
    throw errorConEstado("El local de esta zona no tiene un inventario activo.", 409);

  // Lecturas de la cola offline: validan su inventario/zona original y nunca
  // se reasignan automáticamente a otro inventario activado después.
  if (origen?.inventarioId != null) {
    const origInvId = Number(origen.inventarioId);
    if (!Number.isInteger(origInvId) || origInvId <= 0) {
      throw errorConEstado("Identificador de inventario pendiente invalido.", 400);
    }
    if (origInvId !== Number(inventario.id)) {
      throw errorConEstado("El inventario original de la lectura pendiente ya no está activo o no corresponde a esta tienda. La lectura no fue registrada en otro inventario.", 409);
    }
    if (origen.localId != null && Number(origen.localId) !== Number(inventario.localId)) {
      throw errorConEstado("La lectura pendiente no pertenece a la tienda seleccionada.", 403);
    }
    if (origen.zonaId != null && Number(origen.zonaId) !== Number(sesion.zonaId)) {
      throw errorConEstado("La zona de la lectura pendiente no coincide con la zona activa.", 409);
    }
    if (origen.sesionId != null && Number(origen.sesionId) !== Number(sesion.id)) {
      throw errorConEstado("La sesión de la lectura pendiente no coincide con la sesión activa.", 409);
    }
  }

  const leidoEn = fechaDeCaptura(origen);
  let codigoCorregido = false;
  let codigoUsado = codigoBarras;

  // Busqueda combinada inventario+producto en una sola consulta (JOIN).
  let inventarioProducto = await prisma.inventarioProducto.findFirst({
    where: { inventarioId: inventario.id, producto: { codigoBarras } },
    include: { producto: true },
  });

  // Si no existe el codigo exacto, intentar quitarle el ultimo digito
  // (caso que se presenta cuando el lector agrega un digito extra).
  if (!inventarioProducto && codigoBarras.length >= 7) {
    const sinUltimo = codigoBarras.slice(0, -1);
    const ipCorregido = await prisma.inventarioProducto.findFirst({
      where: { inventarioId: inventario.id, producto: { codigoBarras: sinUltimo } },
      include: { producto: true },
    });
    if (ipCorregido) {
      inventarioProducto = ipCorregido;
      codigoCorregido = true;
      codigoUsado = sinUltimo;
    }
  }

  if (!inventarioProducto) {
    const existeEnCatalogo = await prisma.producto.findUnique({ where: { codigoBarras } });
    let existeCorregido = null;
    if (!existeEnCatalogo && codigoBarras.length >= 7) {
      existeCorregido = await prisma.producto.findUnique({ where: { codigoBarras: codigoBarras.slice(0, -1) } });
    }
    if (!existeEnCatalogo && !existeCorregido) {
      // Código completamente desconocido: se registra como N/A para que no se
      // pierda la lectura, pero se avisa que no está en ningún catálogo.
      const [totalEscaneosZona, totalNovedadesZona] = await Promise.all([
        prisma.escaneo.count({ where: { zonaId: sesion.zonaId, inventarioId: inventario.id } }),
        prisma.escaneoNovedad.count({ where: { zonaId: sesion.zonaId, inventarioId: inventario.id } }),
      ]);
      const posicion = totalEscaneosZona + totalNovedadesZona + 1;
      const novedad = await conInventarioActivo(inventario.id, sesion.zona.localId, (tx) =>
        tx.escaneoNovedad.create({
          data: {
            inventarioId: inventario.id,
            zonaId: sesion.zonaId,
            usuarioId: usuario.id,
            codigoLeido: codigoBarras,
            descripcion: null,
            posicion,
            ...(leidoEn ? { leidoEn } : {}),
          },
        }),
      );
      emitirLocal(inventario.localId, {
        type: "novedad",
        tipo: "novedad",
        inventarioId: inventario.id,
        localId: inventario.localId,
        zonaId: sesion.zona.id,
        zona: sesion.zona.nombre || `Zona ${sesion.zona.numero}`,
        zonaNumero: sesion.zona.numero,
        usuarioId: usuario.id,
        usuario: usuario.nombre || "",
        codigoBarras,
        posicion,
        fecha: novedad.leidoEn,
      });
      return {
        mensaje: "Producto registrado como N/A (código no encontrado en el catálogo).",
        novedad: true,
        escaneo: {
          id: String(novedad.id),
          codigoBarras,
          cantidad: 1,
          leidoEn: novedad.leidoEn,
          zona: sesion.zona.numero,
          posicion,
          producto: (await (async () => {
            const ident = await obtenerIdentificacion(inventario.id, codigoBarras);
            return ident
              ? { descripcion: ident.descripcion || null, item: ident.item || null, referencia: ident.referencia || null, estilo: ident.estilo || null, genero: ident.genero || null, detalle1: ident.detalle1 || null, detalle2: ident.detalle2 || null, subGrupo: ident.subGrupo || null }
              : { descripcion: null };
          })()),
        },
      };
    }

    // El código existe en el catálogo global pero NO pertenece al inventario
    // activo de este local: es un sobrante o un producto trocado. Se registra
    // como N/A (novedad) con su posición dentro de la zona, para que aparezca
    // en el apartado de N/A del reporte/monitoreo.
    const productoNovedad = existeEnCatalogo || existeCorregido;
    const [totalEscaneosZona, totalNovedadesZona] = await Promise.all([
      prisma.escaneo.count({ where: { zonaId: sesion.zonaId, inventarioId: inventario.id } }),
      prisma.escaneoNovedad.count({ where: { zonaId: sesion.zonaId, inventarioId: inventario.id } }),
    ]);
    const posicion = totalEscaneosZona + totalNovedadesZona + 1;
    const novedad = await conInventarioActivo(inventario.id, sesion.zona.localId, (tx) =>
      tx.escaneoNovedad.create({
        data: {
          inventarioId: inventario.id,
          zonaId: sesion.zonaId,
          usuarioId: usuario.id,
          codigoLeido: codigoBarras,
          descripcion: productoNovedad?.descripcion || null,
          posicion,
          ...(leidoEn ? { leidoEn } : {}),
        },
      }),
    );

    emitirLocal(inventario.localId, {
      type: "novedad",
      tipo: "novedad",
      inventarioId: inventario.id,
      localId: inventario.localId,
      zonaId: sesion.zona.id,
      zona: sesion.zona.nombre || `Zona ${sesion.zona.numero}`,
      zonaNumero: sesion.zona.numero,
      usuarioId: usuario.id,
      usuario: usuario.nombre || "",
      codigoBarras,
      posicion,
      fecha: novedad.leidoEn,
    });

    return {
      mensaje: "Producto registrado como N/A (no pertenece al inventario activo).",
      novedad: true,
      escaneo: {
        id: String(novedad.id),
        codigoBarras,
        cantidad: 1,
        leidoEn: novedad.leidoEn,
        zona: sesion.zona.numero,
        posicion,
        producto: (await (async () => {
          const ident = await obtenerIdentificacion(inventario.id, codigoBarras);
          if (ident) {
            return { descripcion: ident.descripcion || productoNovedad?.descripcion || null, item: ident.item || null, referencia: ident.referencia || null, estilo: ident.estilo || null, genero: ident.genero || null, detalle1: ident.detalle1 || null, detalle2: ident.detalle2 || null, subGrupo: ident.subGrupo || null };
          }
          return { descripcion: productoNovedad?.descripcion || null };
        })()),
      },
    };
  }


  // Cada lectura válida suma una unidad. No se rechazan lecturas consecutivas automáticamente:
  // algunas referencias pueden tener varias unidades físicas con el mismo código.
  const escaneo = await conInventarioActivo(inventario.id, sesion.zona.localId, (tx) =>
    tx.escaneo.create({
      data: {
        inventarioId: inventario.id,
        inventarioProductoId: inventarioProducto.id,
        usuarioId: usuario.id,
        zonaId: sesion.zonaId,
        codigoLeido: codigoBarras,
        cantidad: 1,
        ...(leidoEn ? { leidoEn } : {}),
      },
      include: {
        inventarioProducto: { include: { producto: true } },
        zona: true,
      },
    }),
  );

  // Totales para el monitoreo en vivo y para el resumen del propio empleado.
  // Se calculan dentro de MySQL (COUNT/SUM) en una sola pasada con índice, en
  // lugar de traer todas las filas de la zona/sesión al servidor: así el costo
  // por lectura no depende de cuántos códigos distintos se hayan escaneado.
  const [zonaResumen, mioResumen] = await Promise.all([
    prisma.$queryRaw`
      SELECT CAST(COALESCE(SUM(cantidad), 0) AS SIGNED) AS unidades,
             CAST(COUNT(DISTINCT codigoLeido) AS SIGNED) AS unicos
      FROM Escaneo
      WHERE zonaId = ${sesion.zonaId}`,
    prisma.$queryRaw`
      SELECT CAST(COALESCE(SUM(cantidad), 0) AS SIGNED) AS unidades,
             CAST(COUNT(DISTINCT inventarioProductoId) AS SIGNED) AS distintos
      FROM Escaneo
      WHERE inventarioId = ${inventario.id} AND usuarioId = ${usuario.id}`,
  ]);

  const totalEnZona = Number(zonaResumen[0]?.unidades || 0);
  const totalUnicosEnZona = Number(zonaResumen[0]?.unicos || 0);
  const misUnidades = Number(mioResumen[0]?.unidades || 0);
  const misDistintos = Number(mioResumen[0]?.distintos || 0);
  const productoInfo = descriptoresDeInventarioProducto(escaneo.inventarioProducto);

  // Avisa en vivo a quien esté viendo este local (el panel de administración).
  emitirLocal(inventario.localId, {
    type: "escaneo",
    tipo: "escaneo",
    inventarioId: inventario.id,
    localId: inventario.localId,
    zonaId: escaneo.zona.id,
    zona: escaneo.zona.nombre || `Zona ${escaneo.zona.numero}`,
    zonaNumero: escaneo.zona.numero,
    usuarioId: usuario.id,
    usuario: usuario.nombre || "",
    usuarioColor: usuario.color || null,
    rol: usuario.rol || "",
    barcode: codigoBarras,
    codigoBarras,
    referencia: productoInfo.referencia || productoInfo.item || productoInfo.estilo || "",
    estilo: productoInfo.estilo || "",
    descripcion: productoInfo.descripcion || "",
    cantidad: escaneo.cantidad,
    totalEnZona,
    totalUnicosEnZona,
    leidoEn: escaneo.leidoEn,
    fecha: escaneo.leidoEn,
  });

  return {
    mensaje: codigoCorregido
      ? "Unidad registrada correctamente (corrección automática: se ajustó el código escaneado)."
      : "Unidad registrada correctamente.",
    escaneo: {
      id: String(escaneo.id),
      codigoBarras: escaneo.codigoLeido,
      cantidad: escaneo.cantidad,
      leidoEn: escaneo.leidoEn,
      zona: escaneo.zona.numero,
      producto: productoInfo,
    },
    correccion: codigoCorregido
      ? { aplicado: true, leido: codigoBarras, usado: codigoUsado }
      : null,
    // El resumen del empleado viaja en la misma respuesta para que el celular
    // no tenga que pedir /resumen-mio después de cada lectura.
    resumen: {
      unidades: misUnidades,
      productosDistintos: misDistintos,
      totalEnZona,
      totalUnicosEnZona,
    },
  };
}

// Últimos escaneos de una zona (para que el panel de monitoreo muestre
// actividad histórica y no solo lo que ocurra mientras la pantalla está abierta).
export async function escaneosRecientes(zonaId, limit = 50) {
  const zona = await prisma.zona.findUnique({
    where: { id: zonaId },
    select: { id: true, numero: true, nombre: true, localId: true },
  });
  if (!zona) throw errorConEstado("Zona no encontrada.", 404);

  const inventario = await prisma.inventario.findFirst({
    where: { estado: "ACTIVO", localId: zona.localId },
    orderBy: { fechaInventario: "desc" },
    select: { id: true },
  });

  const escaneos = await prisma.escaneo.findMany({
    where: { zonaId, ...(inventario ? { inventarioId: inventario.id } : { id: -1 }) },
    orderBy: { leidoEn: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
    include: {
      usuario: { select: { id: true, nombre: true, color: true, rol: true } },
      inventarioProducto: { include: { producto: true } },
    },
  });

  return escaneos.map((e) => {
    const info = descriptoresDeInventarioProducto(e.inventarioProducto);
    return {
      tipo: "escaneo",
      type: "escaneo",
      inventarioId: inventario?.id ?? null,
      localId: zona.localId,
      zonaId: zona.id,
      zona: zona.nombre || `Zona ${zona.numero}`,
      zonaNumero: zona.numero,
      usuarioId: e.usuario.id,
      usuario: e.usuario.nombre,
      usuarioColor: e.usuario.color,
      rol: e.usuario.rol,
      barcode: e.codigoLeido,
      codigoBarras: e.codigoLeido,
      referencia: info.referencia || info.item || info.estilo || "",
      estilo: info.estilo || "",
      descripcion: info.descripcion || "",
      cantidad: e.cantidad,
      totalEnZona: null,
      totalUnicosEnZona: null,
      leidoEn: e.leidoEn,
      fecha: e.leidoEn,
    };
  });
}

// Detalle completo de un usuario en un inventario: zona activa, zonas que
// escaneó (con conteos) y productos escaneados (con unidades).
export async function detalleUsuarioInventario(inventarioId, usuarioId) {
  const usuario = await prisma.usuario.findUnique({
    where: { id: usuarioId },
    select: { id: true, nombre: true, color: true, rol: true },
  });
  if (!usuario) throw errorConEstado("Usuario no encontrado.", 404);

  const sesionActiva = await prisma.sesionZona.findFirst({
    where: { usuarioId, estado: "ACTIVA" },
    include: { zona: { select: { id: true, numero: true, nombre: true, localId: true } } },
    orderBy: { inicio: "desc" },
  });
  // Solo la sesión activa que pertenezca al inventario (mismo local).
  const inventario = await prisma.inventario.findUnique({ where: { id: inventarioId }, select: { localId: true } });
  const zonaActiva = sesionActiva && inventario && sesionActiva.zona.localId === inventario.localId
    ? { id: sesionActiva.zona.id, numero: sesionActiva.zona.numero, nombre: sesionActiva.zona.nombre }
    : null;

  const porZona = await prisma.escaneo.groupBy({
    by: ["zonaId"],
    where: { inventarioId, usuarioId },
    _sum: { cantidad: true },
    _count: { id: true },
    _min: { leidoEn: true },
    _max: { leidoEn: true },
  });
  const zonaIds = porZona.map((z) => z.zonaId);
  const zonasInfo = zonaIds.length
    ? await prisma.zona.findMany({ where: { id: { in: zonaIds } }, select: { id: true, numero: true, nombre: true } })
    : [];
  const zonaMap = new Map(zonasInfo.map((z) => [z.id, z]));
  const zonas = porZona.map((z) => ({
    zonaId: z.zonaId,
    zona: zonaMap.get(z.zonaId)?.numero ?? z.zonaId,
    zonaNombre: zonaMap.get(z.zonaId)?.nombre || `Zona ${zonaMap.get(z.zonaId)?.numero ?? z.zonaId}`,
    unidades: z._sum.cantidad || 0,
    lecturas: z._count.id || 0,
    primeraLectura: z._min.leidoEn,
    ultimaLectura: z._max.leidoEn,
  })).sort((a, b) => a.zona - b.zona);

  const porProducto = await prisma.escaneo.groupBy({
    by: ["inventarioProductoId"],
    where: { inventarioId, usuarioId },
    _sum: { cantidad: true },
    _count: { id: true },
    _min: { leidoEn: true },
    _max: { leidoEn: true },
  });
  const ipIds = porProducto.map((p) => p.inventarioProductoId);
  const ips = ipIds.length
    ? await prisma.inventarioProducto.findMany({
        where: { id: { in: ipIds } },
        include: { producto: { select: { codigoBarras: true, descripcion: true, item: true } } },
      })
    : [];
  const ipMap = new Map(ips.map((ip) => [ip.id, ip]));
  const productos = porProducto.map((p) => {
    const ip = ipMap.get(p.inventarioProductoId);
    return {
      codigoBarras: ip?.producto?.codigoBarras || "",
      descripcion: ip?.descripcion || ip?.producto?.descripcion || "",
      item: ip?.item || ip?.producto?.item || "",
      unidades: p._sum.cantidad || 0,
      lecturas: p._count.id || 0,
      primeraLectura: p._min.leidoEn,
      ultimaLectura: p._max.leidoEn,
    };
  }).sort((a, b) => b.unidades - a.unidades);

  return {
    usuario: { id: usuario.id, nombre: usuario.nombre, color: usuario.color, rol: usuario.rol },
    zonaActiva,
    zonas,
    productos,
    totales: {
      unidades: zonas.reduce((s, z) => s + z.unidades, 0),
      lecturas: zonas.reduce((s, z) => s + z.lecturas, 0),
      productosDistintos: productos.length,
    },
  };
}

// Listado completo (lectura por lectura) de un usuario en una zona específica.
// Incluye tanto los escaneos válidos como las novedades (N/A), ordenados por
// fecha de escaneo, con una posición unificada (1, 2, 3...) según el orden real.
export async function detalleUsuarioZona(inventarioId, usuarioId, zonaId) {
  const [escaneos, novedades] = await Promise.all([
    prisma.escaneo.findMany({
      where: { inventarioId, usuarioId, zonaId },
      orderBy: { leidoEn: "asc" },
      include: {
        inventarioProducto: {
          include: { producto: { select: { codigoBarras: true, descripcion: true, item: true, detalle1: true, detalle2: true, referencia: true, estilo: true } } },
        },
      },
    }),
    prisma.escaneoNovedad.findMany({
      where: { inventarioId, usuarioId, zonaId },
      orderBy: { leidoEn: "asc" },
    }),
  ]);


  const idents = await identificacionesPorInventario(inventarioId);
  const items = [
    ...escaneos.map((e) => {
      const info = descriptoresDeInventarioProducto(e.inventarioProducto);
      return {
        id: String(e.id),
        tipo: "escaneo",
        inventarioId,
        usuarioId,
        zonaId,
        leidoEn: e.leidoEn,
        codigoBarras: info.codigoBarras || e.codigoLeido,
        descripcion: info.descripcion || "",
        item: info.item || "",
        cantidad: e.cantidad,
        esNovedad: false,
        referencia: info.referencia || info.item || info.estilo || "",
        estilo: info.estilo || "",
        talla: info.detalle1 || "",
        color: info.detalle2 || "",
        genero: info.genero || "",
        subGrupo: info.subGrupo || "",
      };
    }),
    ...novedades.map((n) => {
      const id = idents.get(n.codigoLeido);
      return {
        id: String(n.id),
        tipo: "novedad",
        inventarioId,
        usuarioId,
        zonaId,
        leidoEn: n.leidoEn,
        codigoBarras: n.codigoLeido,
        descripcion: id?.descripcion || n.descripcion || "N/A (no pertenece al inventario)",
        item: id?.item || "",
        cantidad: 1,
        esNovedad: true,
        referencia: id?.referencia || "",
        estilo: id?.estilo || "",
        talla: id?.detalle1 || "",
        color: id?.detalle2 || "",
        genero: id?.genero || "",
        subGrupo: id?.subGrupo || "",
        esIdentificado: !!id,
      };
    }),
  ].sort((a, b) => new Date(a.leidoEn) - new Date(b.leidoEn));

  return items.map((it, idx) => ({ posicion: idx + 1, ...it }));
}

export async function detalleZona(inventarioId, zonaId, { usuarioId = null, q = "", page = 1, pageSize = 50 } = {}) {
  const invId = Number(inventarioId);
  const zId = Number(zonaId);
  const term = String(q || "").trim().toLowerCase();
  const idents = await identificacionesPorInventario(inventarioId);

  const whereEsc = { inventarioId: invId, zonaId: zId };
  if (usuarioId) whereEsc.usuarioId = Number(usuarioId);

  const whereNov = { inventarioId: invId, zonaId: zId };
  if (usuarioId) whereNov.usuarioId = Number(usuarioId);

  // Búsqueda por código, referencia o descripción (en memoria, sobre los
  // campos ya cargados; el volumen por zona es manejable).
  const [escaneos, novedades] = await Promise.all([
    prisma.escaneo.findMany({
      where: whereEsc,
      orderBy: { leidoEn: "asc" },
      include: {
        inventarioProducto: {
          include: { producto: { select: { codigoBarras: true, descripcion: true, item: true, detalle1: true, detalle2: true, referencia: true, estilo: true, genero: true, subGrupo: true } } },
        },
        usuario: { select: { id: true, nombre: true, color: true } },
      },
    }),
    prisma.escaneoNovedad.findMany({
      where: whereNov,
      orderBy: { leidoEn: "asc" },
      include: { usuario: { select: { id: true, nombre: true, color: true } } },
    }),
  ]);

  const items = [
    ...escaneos.map((e) => {
      const info = descriptoresDeInventarioProducto(e.inventarioProducto);
      return {
        id: String(e.id),
        tipo: "escaneo",
        inventarioId: invId,
        usuarioId: e.usuarioId,
        zonaId: zId,
        leidoEn: e.leidoEn,
        codigoBarras: info.codigoBarras || e.codigoLeido,
        descripcion: info.descripcion || "",
        item: info.item || "",
        cantidad: e.cantidad,
        esNovedad: false,
        referencia: info.referencia || info.item || info.estilo || "",
        estilo: info.estilo || "",
        talla: info.detalle1 || "",
        color: info.detalle2 || "",
        genero: info.genero || "",
        subGrupo: info.subGrupo || "",
        usuarioNombre: e.usuario?.nombre || "",
        usuarioColor: e.usuario?.color || null,
      };
    }),
    ...novedades.map((n) => {
      const id = idents.get(n.codigoLeido);
      return {
        id: String(n.id),
        tipo: "novedad",
        inventarioId: invId,
        usuarioId: n.usuarioId,
        zonaId: zId,
        leidoEn: n.leidoEn,
        codigoBarras: n.codigoLeido,
        descripcion: id?.descripcion || n.descripcion || "N/A (no pertenece al inventario)",
        item: id?.item || "",
        cantidad: 1,
        esNovedad: true,
        referencia: id?.referencia || "",
        estilo: id?.estilo || "",
        talla: id?.detalle1 || "",
        color: id?.detalle2 || "",
        genero: id?.genero || "",
        subGrupo: id?.subGrupo || "",
        usuarioNombre: n.usuario?.nombre || "",
        usuarioColor: n.usuario?.color || null,
        esIdentificado: !!id,
      };
    }),
  ].sort((a, b) => new Date(a.leidoEn) - new Date(b.leidoEn));

  // Filtro por texto (código, referencia, descripción).
  const filtrados = term
    ? items.filter((it) => {
        const hay = (v) => String(v || "").toLowerCase().includes(term);
        return hay(it.codigoBarras) || hay(it.referencia) || hay(it.descripcion) || hay(it.item);
      })
    : items;

  const total = filtrados.length;
  const ps = Math.max(1, Number(pageSize) || 50);
  const pg = Math.max(1, Number(page) || 1);
  const inicio = (pg - 1) * ps;
  const pagina = filtrados.slice(inicio, inicio + ps).map((it, idx) => ({ posicion: inicio + idx + 1, ...it }));

  return { total, page: pg, pageSize: ps, items: pagina };
}
export async function resumenZona(inventarioId, zonaId) {
  const invId = Number(inventarioId);
  const zId = Number(zonaId);
  const [escaneos, novedades] = await Promise.all([
    prisma.escaneo.findMany({
      where: { inventarioId: invId, zonaId: zId },
      select: { usuarioId: true, cantidad: true, usuario: { select: { id: true, nombre: true, color: true } } },
    }),
    prisma.escaneoNovedad.findMany({
      where: { inventarioId: invId, zonaId: zId },
      select: { usuarioId: true, usuario: { select: { id: true, nombre: true, color: true } } },
    }),
  ]);
  const map = new Map();
  let totalUnidades = 0;
  let totalLecturas = 0;
  for (const e of escaneos) {
    totalUnidades += e.cantidad || 1;
    totalLecturas += 1;
    const u = e.usuario || { id: e.usuarioId, nombre: "Empleado", color: null };
    const cur = map.get(e.usuarioId) || { usuarioId: e.usuarioId, nombre: u.nombre, color: u.color, unidades: 0, lecturas: 0 };
    cur.unidades += e.cantidad || 1;
    cur.lecturas += 1;
    map.set(e.usuarioId, cur);
  }
  for (const n of novedades) {
    totalUnidades += 1;
    totalLecturas += 1;
    const u = n.usuario || { id: n.usuarioId, nombre: "Empleado", color: null };
    const cur = map.get(n.usuarioId) || { usuarioId: n.usuarioId, nombre: u.nombre, color: u.color, unidades: 0, lecturas: 0 };
    cur.unidades += 1;
    cur.lecturas += 1;
    map.set(n.usuarioId, cur);
  }
  const empleados = Array.from(map.values()).sort((a, b) => b.unidades - a.unidades);
  return { totalUnidades, totalLecturas, empleados };
}
export async function detalleCodigo(inventarioId, codigoBarras, { page = 1, pageSize = 50 } = {}) {
  const invId = Number(inventarioId);
  const code = String(codigoBarras || "").trim();
  const idents = await identificacionesPorInventario(inventarioId);

  const [escaneos, novedades] = await Promise.all([
    prisma.escaneo.findMany({
      where: { inventarioId: invId, inventarioProducto: { producto: { codigoBarras: code } } },
      orderBy: { leidoEn: "asc" },
      include: {
        inventarioProducto: { include: { producto: { select: { codigoBarras: true, descripcion: true, item: true, detalle1: true, detalle2: true, referencia: true, estilo: true, genero: true, subGrupo: true } } } },
        zona: { select: { id: true, numero: true, nombre: true, tipo: true } },
        usuario: { select: { id: true, nombre: true, color: true } },
      },
    }),
    prisma.escaneoNovedad.findMany({
      where: { inventarioId: invId, codigoLeido: code },
      orderBy: { leidoEn: "asc" },
      include: { zona: { select: { id: true, numero: true, nombre: true, tipo: true } }, usuario: { select: { id: true, nombre: true, color: true } } },
    }),
  ]);

  const items = [
    ...escaneos.map((e) => {
      const info = descriptoresDeInventarioProducto(e.inventarioProducto);
      return {
        id: String(e.id),
        tipo: "escaneo",
        inventarioId: invId,
        usuarioId: e.usuarioId,
        zonaId: e.zonaId,
        zonaNumero: e.zona?.numero,
        zonaNombre: e.zona?.nombre || `Zona ${e.zona?.numero}`,
        zonaTipo: e.zona?.tipo || "PDV",
        leidoEn: e.leidoEn,
        codigoBarras: info.codigoBarras || e.codigoLeido,
        descripcion: info.descripcion || "",
        item: info.item || "",
        cantidad: e.cantidad,
        esNovedad: false,
        referencia: info.referencia || info.item || info.estilo || "",
        estilo: info.estilo || "",
        talla: info.detalle1 || "",
        color: info.detalle2 || "",
        genero: info.genero || "",
        subGrupo: info.subGrupo || "",
        usuarioNombre: e.usuario?.nombre || "",
        usuarioColor: e.usuario?.color || null,
      };
    }),
    ...novedades.map((n) => {
      const id = idents.get(n.codigoLeido);
      return {
        id: String(n.id),
        tipo: "novedad",
        inventarioId: invId,
        usuarioId: n.usuarioId,
        zonaId: n.zonaId,
        zonaNumero: n.zona?.numero,
        zonaNombre: n.zona?.nombre || `Zona ${n.zona?.numero}`,
        zonaTipo: n.zona?.tipo || "PDV",
        leidoEn: n.leidoEn,
        codigoBarras: n.codigoLeido,
        descripcion: id?.descripcion || n.descripcion || "N/A (no pertenece al inventario)",
        item: id?.item || "",
        cantidad: 1,
        esNovedad: true,
        referencia: id?.referencia || "",
        estilo: id?.estilo || "",
        talla: id?.detalle1 || "",
        color: id?.detalle2 || "",
        genero: id?.genero || "",
        subGrupo: id?.subGrupo || "",
        usuarioNombre: n.usuario?.nombre || "",
        usuarioColor: n.usuario?.color || null,
        esIdentificado: !!id,
      };
    }),
  ].sort((a, b) => new Date(a.leidoEn) - new Date(b.leidoEn));

  const total = items.length;
  const ps = Math.max(1, Number(pageSize) || 50);
  const pg = Math.max(1, Number(page) || 1);
  const inicio = (pg - 1) * ps;
  const pagina = items.slice(inicio, inicio + ps).map((it, idx) => ({ posicion: inicio + idx + 1, ...it }));

  return { total, page: pg, pageSize: ps, items: pagina };
}
export async function obtenerIdentificacion(inventarioId, codigoBarras) {
  const invId = Number(inventarioId);
  const code = String(codigoBarras || "").trim();
  if (!Number.isInteger(invId) || invId <= 0 || !code) return null;
  return prisma.identificacionCodigo.findUnique({
    where: { inventarioId_codigoBarras: { inventarioId: invId, codigoBarras: code } },
    include: { usuario: { select: { id: true, nombre: true, color: true } } },
  });
}

export async function guardarIdentificacion(usuario, inventarioId, codigoBarras, data, modalidad, codigoFuente) {
  const invId = Number(inventarioId);
  const code = String(codigoBarras || "").trim();
  if (!Number.isInteger(invId) || invId <= 0) throw errorConEstado("inventarioId inválido.", 400);
  if (!code) throw errorConEstado("codigoBarras es obligatorio.", 400);
  if (usuario?.rol !== "ADMINISTRADORA") throw errorConEstado("Sin permisos.", 403);

  // verificar inventario activo y alcance
  let localIdIdent = null;

  const attrs = {
    referencia: data?.referencia ?? null,
    descripcion: data?.descripcion ?? null,
    item: data?.item ?? null,
    genero: data?.genero ?? null,
    estilo: data?.estilo ?? null,
    detalle1: data?.detalle1 ?? null,
    detalle2: data?.detalle2 ?? null,
    subGrupo: data?.subGrupo ?? null,
  };

  // Bloqueo de fila + validación + escritura en la misma transacción.
  const saved = await prisma.$transaction(async (tx) => {
    const inv = await bloquearInventario(tx, invId, {
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "No se puede identificar en un inventario finalizado.",
    });
    localIdIdent = inv.localId;
    const lecturas = await tx.escaneoNovedad.count({ where: { inventarioId: invId, codigoLeido: code } });
    if (lecturas === 0) throw errorConEstado("El código no tiene lecturas registradas.", 400);
    return tx.identificacionCodigo.upsert({
      where: { inventarioId_codigoBarras: { inventarioId: invId, codigoBarras: code } },
      create: {
        inventarioId: invId,
        codigoBarras: code,
        ...attrs,
        codigoFuente: codigoFuente || null,
        modalidad: modalidad || "manual",
        identificadoPor: usuario.id,
      },
      update: {
        ...attrs,
        codigoFuente: codigoFuente || null,
        modalidad: modalidad || "manual",
        identificadoPor: usuario.id,
      },
      include: { usuario: { select: { id: true, nombre: true, color: true } } },
    });
  });

  emitirLocal(localIdIdent, {
    type: "identificacion_codigo",
    tipo: "identificacion_codigo",
    localId: localIdIdent,
    inventarioId: invId,
    codigoBarras: code,
  });

  return saved;
}

export async function eliminarIdentificacion(usuario, inventarioId, codigoBarras) {
  const invId = Number(inventarioId);
  const code = String(codigoBarras || "").trim();
  if (usuario?.rol !== "ADMINISTRADORA") throw errorConEstado("Sin permisos.", 403);
  await prisma.$transaction(async (tx) => {
    await bloquearInventario(tx, invId, {
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "No se puede modificar un inventario finalizado.",
    });
    await tx.identificacionCodigo.delete({ where: { inventarioId_codigoBarras: { inventarioId: invId, codigoBarras: code } } }).catch(() => {});
  });
  return { ok: true };
}
export async function listarNovedades(inventarioId, zonaId = null, usuarioId = null) {
  const where = { inventarioId };
  if (zonaId) where.zonaId = zonaId;
  if (usuarioId) where.usuarioId = usuarioId;
  // Códigos que ahora sí pertenecen al maestro del inventario: sus novedades
  // (N/A) son obsoletas y se excluyen (y se limpian en BD).
  const productos = await prisma.inventarioProducto.findMany({
    where: { inventarioId },
    include: { producto: { select: { codigoBarras: true } } },
  });
  const codigosMaestro = new Set(productos.map((p) => p.producto.codigoBarras));
  const filas = await prisma.escaneoNovedad.findMany({
    where,
    orderBy: [{ zonaId: "asc" }, { leidoEn: "asc" }],
    include: {
      zona: { select: { id: true, numero: true, nombre: true } },
      usuario: { select: { id: true, nombre: true, color: true } },
    },
  });
  // Reconciliación perezosa: las novedades cuyo código ahora pertenece al maestro
  // se convierten en escaneos (para que cuenten como ya pitados), salvo que ya
  // exista un escaneo de ese código (evita duplicar).
  const obsoletas = filas.filter((f) => codigosMaestro.has(f.codigoLeido));
  for (const nov of obsoletas) {
    const prod = await prisma.producto.findUnique({ where: { codigoBarras: nov.codigoLeido } });
    const invProd = prod
      ? await prisma.inventarioProducto.findUnique({ where: { inventarioId_productoId: { inventarioId, productoId: prod.id } } }).catch(() => null)
      : null;
    if (invProd) {
      const yaConvertido = await prisma.escaneo.findFirst({ where: { inventarioId, codigoLeido: nov.codigoLeido, leidoEn: nov.leidoEn } });
      if (!yaConvertido) {
        await prisma.escaneo.create({
          data: {
            inventarioId,
            inventarioProductoId: invProd.id,
            usuarioId: nov.usuarioId,
            zonaId: nov.zonaId,
            codigoLeido: nov.codigoLeido,
            cantidad: 1,
            leidoEn: nov.leidoEn,
          },
        }).catch(() => {});
      }
    }
    await prisma.escaneoNovedad.delete({ where: { id: nov.id } }).catch(() => {});
  }
  const validas = filas.filter((f) => !codigosMaestro.has(f.codigoLeido));
  // Enriquecer la descripción desde el catálogo global si falta.
  const codigosSinDesc = validas.filter((f) => !f.descripcion).map((f) => f.codigoLeido);
  const productosGlobal = codigosSinDesc.length
    ? await prisma.producto.findMany({ where: { codigoBarras: { in: codigosSinDesc } }, select: { codigoBarras: true, descripcion: true, item: true } })
    : [];
  const globalMap = new Map(productosGlobal.map((p) => [p.codigoBarras, p]));
  return validas.map((f) => {
    const g = !f.descripcion ? globalMap.get(f.codigoLeido) : null;
    return {
    id: String(f.id),
    inventarioId: f.inventarioId,
    zonaId: f.zonaId,
    zona: f.zona.numero,
    zonaNombre: f.zona.nombre || `Zona ${f.zona.numero}`,
    usuario: f.usuario.nombre,
    usuarioColor: f.usuario.color,
    codigoBarras: f.codigoLeido,
    descripcion: f.descripcion || g?.descripcion || g?.item || "",
    posicion: f.posicion,
    leidoEn: f.leidoEn,
  };
});
}

// Eliminación definitiva de una lectura accidental. Solo el dueño de la
// lectura (empleado autenticado) puede eliminarla y solo si pertenece al
// inventario ACTIVO del local (los inventarios finalizados quedan protegidos).
// No hay soft delete ni restauración: la baja es definitiva en la BD.
export async function eliminarEscaneo(usuario, id, tipo) {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) throw errorConEstado("Id de lectura invalido.", 400);
  const tipoLectura = String(tipo || "").trim().toLowerCase();
  if (tipoLectura !== "escaneo" && tipoLectura !== "novedad") {
    throw errorConEstado("tipo de lectura es obligatorio (escaneo o novedad).", 400);
  }

  let localId = null;
  let eliminado = null;
  let evento = null;

  await prisma.$transaction(async (tx) => {
    const esc = tipoLectura === "escaneo"
      ? await tx.escaneo.findUnique({
          where: { id: idNum },
          include: { zona: { select: { id: true, numero: true, nombre: true, localId: true } } },
        })
      : null;
    const novedad = tipoLectura === "novedad"
      ? await tx.escaneoNovedad.findUnique({
          where: { id: idNum },
          include: { zona: { select: { id: true, numero: true, nombre: true, localId: true } } },
        })
      : null;
    const target = esc || novedad;
    if (!target) throw errorConEstado("Lectura no encontrada.", 404);
    const esAdmin = usuario?.rol === "ADMINISTRADORA";
    if (!esAdmin && Number(target.usuarioId) !== Number(usuario.id)) {
      throw errorConEstado("No puedes eliminar una lectura de otro empleado.", 403);
    }
    localId = target.zona.localId;
    const inventarioObjetivo = esc ? esc.inventarioId : novedad.inventarioId;
    // Bloqueo de fila + validación de ACTIVO dentro de la propia transacción.
    const inv = await bloquearInventario(tx, inventarioObjetivo, {
      localId,
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "No puedes eliminar una lectura de un inventario finalizado.",
    });
    const activoActual = await tx.inventario.findFirst({
      where: { estado: "ACTIVO", localId },
      orderBy: { fechaInventario: "desc" },
      select: { id: true },
    });
    if (!activoActual || activoActual.id !== inv.id) {
      throw errorConEstado("No puedes eliminar una lectura de un inventario finalizado.", 409);
    }
    eliminado = esc
      ? await tx.escaneo.delete({ where: { id: esc.id } })
      : await tx.escaneoNovedad.delete({ where: { id: novedad.id } });
    evento = {
      localId,
      inventarioId: inv.id,
      zonaId: target.zonaId,
      zona: target.zona.nombre || `Zona ${target.zona.numero}`,
      zonaNumero: target.zona.numero,
      usuarioId: target.usuarioId,
      codigoBarras: target.codigoLeido,
      leidoEn: target.leidoEn,
      esEscaneo: !!esc,
    };
  });

  const resumen = await resumenMio(usuario, localId);

  emitirLocal(localId, {
    type: "escaneo_eliminado",
    tipo: "escaneo_eliminado",
    localId,
    accion: "eliminar",
    ...evento,
    usuario: usuario.nombre || "",
    fecha: evento.leidoEn,
  });

  const dato = evento.esEscaneo
    ? { id: String(eliminado.id), codigoBarras: eliminado.codigoLeido, cantidad: eliminado.cantidad }
    : { id: String(eliminado.id), codigoBarras: eliminado.codigoLeido };

  return { ok: true, mensaje: "Lectura eliminada definitivamente.", escaneo: dato, resumen };
}

export async function resumenMio(usuario, localIdParam) {
  const sesion = await prisma.sesionZona.findFirst({
    where: { usuarioId: usuario.id, estado: "ACTIVA" },
    include: { zona: true },
    orderBy: { inicio: "desc" },
  });
  // La zona activa se informa al panel del empleado para indicar dónde está contando.
  // Solo aplica si pertenece al local del contexto actual.
  const enContexto = sesion && (!localIdParam || sesion.zona.localId === localIdParam);
  const zonaActiva = enContexto
    ? { id: sesion.zona.id, numero: sesion.zona.numero, nombre: sesion.zona.nombre }
    : null;
  const localId = localIdParam || sesion?.zona?.localId || null;
  const inventario = await prisma.inventario.findFirst({
    where: localId ? { estado: "ACTIVO", localId } : { estado: "ACTIVO" },
    orderBy: { fechaInventario: "desc" },
  });
  const base = {
    zonaActiva,
    inventario: inventario ? { id: inventario.id, nombre: inventario.nombre } : null,
  };
  if (!inventario) return { ...base, unidades: 0, productosDistintos: 0, zonas: [] };

  // Un solo agregado en la base: unidades y referencias distintas del empleado
  // sin traer cada lectura al servidor.
  const [mio, porZona] = await Promise.all([
    prisma.$queryRaw`
      SELECT CAST(COALESCE(SUM(cantidad), 0) AS SIGNED) AS unidades,
             CAST(COUNT(DISTINCT inventarioProductoId) AS SIGNED) AS distintos
      FROM Escaneo
      WHERE inventarioId = ${inventario.id} AND usuarioId = ${usuario.id}`,
    prisma.escaneo.groupBy({
      by: ["zonaId"],
      where: { inventarioId: inventario.id, usuarioId: usuario.id },
      _sum: { cantidad: true },
      _count: { id: true },
    }),
  ]);

  // Conteos por zona del propio empleado (para el panel "Mi conteo": cada zona
  // con su propio total y el total general en `unidades`).
  const zonas = porZona.map((z) => ({
    zonaId: z.zonaId,
    unidades: z._sum.cantidad || 0,
    lecturas: z._count.id || 0,
  }));

  return {
    ...base,
    unidades: Number(mio?.[0]?.unidades || 0),
    productosDistintos: Number(mio?.[0]?.distintos || 0),
    zonas,
  };
}

// === Confirmacion de sobrantes verdaderos (version demo) ===
export async function sobrantesPorInventario(inventarioId) {
  const invId = Number(inventarioId);
  if (!Number.isInteger(invId) || invId <= 0) return [];
  return prisma.clasificacionCodigo.findMany({
    where: { inventarioId: invId, clasificacion: "SOBRANTE_PROPIO" },
    include: { usuario: { select: { id: true, nombre: true, color: true } } },
    orderBy: [{ codigoBarras: "asc" }, { creadoEn: "asc" }],
  });
}

export async function guardarSobranteConfirmado(usuario, inventarioId, codigoBarras, cantidad, editId = null) {
  const invId = Number(inventarioId);
  const code = String(codigoBarras || "").trim();
  const cant = Number(cantidad);
  if (usuario?.rol !== "ADMINISTRADORA") throw errorConEstado("Sin permisos.", 403);
  if (!Number.isInteger(invId) || invId <= 0) throw errorConEstado("inventarioId invalido.", 400);
  if (!code) throw errorConEstado("codigoBarras es obligatorio.", 400);
  if (!Number.isInteger(cant) || cant <= 0) throw errorConEstado("Cantidad invalida.", 400);

  let saved;
  let localId;
  await prisma.$transaction(async (tx) => {
    const inv = await bloquearInventario(tx, invId, {
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "No se puede confirmar en un inventario finalizado.",
    });
    localId = inv.localId;

    const ip = await tx.inventarioProducto.findFirst({
      where: { inventarioId: invId, producto: { codigoBarras: code } },
      select: { id: true, existenciaInicial: true },
    });
    const lecturasOk = await tx.escaneo.count({
      where: { inventarioId: invId, inventarioProducto: { producto: { codigoBarras: code } } },
    });
    const lecturasNov = await tx.escaneoNovedad.count({ where: { inventarioId: invId, codigoLeido: code } });
    const totalLecturas = lecturasOk + lecturasNov;
    if (totalLecturas === 0) throw errorConEstado("El codigo no tiene lecturas registradas.", 400);

    // Un N/A debe estar identificado antes de confirmarse como sobrante verdadero.
    if (!ip) {
      const ident = await tx.identificacionCodigo.findUnique({
        where: { inventarioId_codigoBarras: { inventarioId: invId, codigoBarras: code } },
      });
      if (!ident) throw errorConEstado("El codigo N/A debe identificarse antes de confirmar sobrantes.", 400);
    }

    const existencia = ip ? (Number(ip.existenciaInicial) || 0) : 0;
    const disponibles = Math.max(totalLecturas - existencia, 0);
    if (disponibles <= 0) throw errorConEstado("No hay unidades disponibles para confirmar.", 400);

    const existentes = await tx.clasificacionCodigo.findMany({
      where: { inventarioId: invId, codigoBarras: code, clasificacion: "SOBRANTE_PROPIO", ...(editId ? { NOT: { id: Number(editId) } } : {}) },
      select: { cantidad: true },
    });
    const yaConfirmado = existentes.reduce((s, c) => s + (c.cantidad || 0), 0);
    if (yaConfirmado + cant > disponibles) throw errorConEstado("La cantidad supera las unidades disponibles.", 400);

    if (editId) {
      const idNum = Number(editId);
      const row = await tx.clasificacionCodigo.findUnique({ where: { id: idNum } });
      if (!row || row.inventarioId !== invId || row.codigoBarras !== code) throw errorConEstado("Confirmacion no encontrada.", 404);
      saved = await tx.clasificacionCodigo.update({
        where: { id: idNum },
        data: { cantidad: cant, usuarioId: usuario.id },
        include: { usuario: { select: { id: true, nombre: true, color: true } } },
      });
    } else {
      saved = await tx.clasificacionCodigo.create({
        data: { inventarioId: invId, codigoBarras: code, clasificacion: "SOBRANTE_PROPIO", cantidad: cant, usuarioId: usuario.id },
        include: { usuario: { select: { id: true, nombre: true, color: true } } },
      });
    }
  });

  emitirLocal(localId, {
    type: "sobrante_confirmado",
    tipo: "sobrante_confirmado",
    localId,
    inventarioId: invId,
    codigoBarras: code,
  });
  return saved;
}

export async function eliminarSobranteConfirmado(usuario, id) {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) throw errorConEstado("Id invalido.", 400);
  if (usuario?.rol !== "ADMINISTRADORA") throw errorConEstado("Sin permisos.", 403);
  const row = await prisma.clasificacionCodigo.findUnique({ where: { id: idNum } });
  if (!row) throw errorConEstado("Confirmacion no encontrada.", 404);
  const inv = await prisma.$transaction(async (tx) => {
    const bloqueado = await bloquearInventario(tx, row.inventarioId, {
      estadoRequerido: "ACTIVO",
      mensajeBloqueo: "No se puede modificar un inventario finalizado.",
    });
    await tx.clasificacionCodigo.delete({ where: { id: idNum } });
    return bloqueado;
  });
  emitirLocal(inv.localId, {
    type: "sobrante_confirmado",
    tipo: "sobrante_confirmado",
    localId: inv.localId,
    inventarioId: row.inventarioId,
    codigoBarras: row.codigoBarras,
  });
  return { ok: true };
}

