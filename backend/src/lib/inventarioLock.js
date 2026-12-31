// Bloqueo consistente de la fila de Inventario antes de cualquier escritura
// que pueda alterar el resultado de un conteo. Siempre se adquiere primero
// este bloqueo (mismo orden en todos los servicios) para evitar deadlocks.

export function errorDeEstado(mensaje, status, extra = {}) {
  const error = new Error(mensaje);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

// `client` debe ser un cliente Prisma o un cliente transaccional `tx`.
// Devuelve la fila bloqueada del inventario.
export async function bloquearInventario(client, inventarioId, {
  localId = null,
  estadoRequerido = "ACTIVO",
  mensajeBloqueo = "El inventario fue cerrado. No se pueden realizar modificaciones.",
} = {}) {
  const id = Number(inventarioId);
  if (!Number.isInteger(id) || id <= 0) throw errorDeEstado("inventarioId invalido.", 400);
  const filas = await client.$queryRaw`
    SELECT id, localId, estado, fechaInventario FROM Inventario WHERE id = ${id} FOR UPDATE
  `;
  if (!filas.length) throw errorDeEstado("Inventario no encontrado.", 404);
  const inv = filas[0];
  if (localId !== null && Number(inv.localId) !== Number(localId)) {
    throw errorDeEstado("El inventario no pertenece a la tienda seleccionada.", 403);
  }
  if (estadoRequerido && inv.estado !== estadoRequerido) {
    throw errorDeEstado(mensajeBloqueo, 409);
  }
  return {
    id: Number(inv.id),
    localId: Number(inv.localId),
    estado: inv.estado,
    fechaInventario: inv.fechaInventario,
  };
}

// Bloquea TODAS las filas de Inventario de un local en orden determinista
// (id ascendente). Lo usan las operaciones que pueden competir entre sí sobre
// el inventario activo de la tienda (cierre, activación, reinicio, maestra,
// eliminación) para serializarse sin deadlocks y sin depender de la caché.
export async function bloquearInventariosDelLocal(client, localId) {
  const id = Number(localId);
  if (!Number.isInteger(id) || id <= 0) throw errorDeEstado("localId invalido.", 400);
  // Primero se enumeran los ids y después se bloquean por clave primaria en
  // orden ascendente. Evita los next-key/gap locks del índice secundario
  // [localId, estado] que producían deadlocks cuando varias operaciones del
  // mismo local (cierre, activar, reiniciar) competían al mismo tiempo.
  const ids = await client.$queryRaw`
    SELECT id FROM Inventario WHERE localId = ${id} ORDER BY id ASC
  `;
  const bloqueadas = [];
  for (const fila of ids) {
    const [inv] = await client.$queryRaw`
      SELECT id, localId, estado, fechaInventario FROM Inventario
      WHERE id = ${Number(fila.id)} FOR UPDATE
    `;
    if (inv) {
      bloqueadas.push({
        id: Number(inv.id),
        localId: Number(inv.localId),
        estado: inv.estado,
        fechaInventario: inv.fechaInventario,
      });
    }
  }
  return bloqueadas;
}

// Abre una transacción sobre el cliente global, bloquea el inventario y
// ejecuta `operacion(tx, inv)` manteniendo el bloqueo hasta el commit.
// Para transacciones propias del llamador, usar `bloquearInventario(tx, id)`.
export async function conInventarioBloqueado(prisma, inventarioId, opciones, operacion) {
  const opts = typeof opciones === "function" ? {} : (opciones || {});
  const fn = typeof opciones === "function" ? opciones : operacion;
  return prisma.$transaction(async (tx) => {
    const inv = await bloquearInventario(tx, inventarioId, opts);
    return fn(tx, inv);
  });
}
