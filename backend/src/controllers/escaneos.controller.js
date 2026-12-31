import { z } from "zod";
import { detalleCodigo, detalleUsuarioInventario, detalleUsuarioZona, detalleZona, eliminarEscaneo, eliminarSobranteConfirmado, guardarIdentificacion, eliminarIdentificacion, guardarSobranteConfirmado, listarNovedades, obtenerIdentificacion, registrarEscaneo, resumenMio, resumenZona, sobrantesPorInventario, escaneosRecientes } from "../services/escaneos.service.js";

export async function crear(req, res, next) {
  try {
    const datos = z.object({
      codigoBarras: z.string().trim().min(6).max(64),
      inventarioId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
      localId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
      zonaId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
      sesionId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
      fechaCaptura: z.string().optional(),
    }).parse(req.body);

    res.status(201).json(await registrarEscaneo(req.usuario, datos.codigoBarras, datos));
  } catch (error) {
    // El código inexistente devuelve detalles extra para que el lector pueda
    // mostrar una ayuda sin perder el mensaje de error estándar.
    if (error.codigoEscaneado)
      return res.status(error.status || 404).json({
        error: error.message,
        detalle: error.detalle,
        codigoEscaneado: error.codigoEscaneado,
      });
    next(error);
  }
}

export async function resumen(req, res, next) {
  try {
    const localIdParam = req.query.localId ? Number(req.query.localId) : null;
    if (localIdParam !== null && (!Number.isInteger(localIdParam) || localIdParam <= 0))
      return res.status(400).json({ error: "localId invalido." });
    res.json(await resumenMio(req.usuario, localIdParam));
  } catch (error) { next(error); }
}

export async function recientes(req, res, next) {
  try {
    const zonaId = Number(req.query.zonaId);
    if (!Number.isInteger(zonaId) || zonaId <= 0)
      return res.status(400).json({ error: "zonaId es obligatorio." });
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    res.json({ escaneos: await escaneosRecientes(zonaId, limit) });
  } catch (error) { next(error); }
}

export async function novedades(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    const zonaId = req.query.zonaId ? Number(req.query.zonaId) : null;
    if (zonaId !== null && (!Number.isInteger(zonaId) || zonaId <= 0))
      return res.status(400).json({ error: "zonaId invalido." });
    const usuarioId = req.query.usuarioId ? Number(req.query.usuarioId) : null;
    if (usuarioId !== null && (!Number.isInteger(usuarioId) || usuarioId <= 0))
      return res.status(400).json({ error: "usuarioId invalido." });
    res.json({ novedades: await listarNovedades(inventarioId, zonaId, usuarioId) });
  } catch (error) { next(error); }
}

export async function detalleUsuario(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    const usuarioId = Number(req.query.usuarioId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!Number.isInteger(usuarioId) || usuarioId <= 0)
      return res.status(400).json({ error: "usuarioId es obligatorio." });
    res.json(await detalleUsuarioInventario(inventarioId, usuarioId));
  } catch (error) { next(error); }
}

export async function detalleUsuarioZonaCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    const usuarioId = Number(req.query.usuarioId);
    const zonaId = Number(req.query.zonaId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!Number.isInteger(usuarioId) || usuarioId <= 0)
      return res.status(400).json({ error: "usuarioId es obligatorio." });
    if (!Number.isInteger(zonaId) || zonaId <= 0)
      return res.status(400).json({ error: "zonaId es obligatorio." });
    res.json({ productos: await detalleUsuarioZona(inventarioId, usuarioId, zonaId) });
  } catch (error) { next(error); }
}

export async function detalleZonaCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    const zonaId = Number(req.query.zonaId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!Number.isInteger(zonaId) || zonaId <= 0)
      return res.status(400).json({ error: "zonaId es obligatorio." });
    const usuarioId = req.query.usuarioId ? Number(req.query.usuarioId) : null;
    const q = req.query.q || "";
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 50;
    const data = await detalleZona(inventarioId, zonaId, { usuarioId: usuarioId && Number.isInteger(usuarioId) ? usuarioId : null, q, page, pageSize });
    res.json(data);
  } catch (error) { next(error); }
}
export async function detalleCodigoCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    const codigoBarras = String(req.query.codigoBarras || "").trim();
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!codigoBarras) return res.status(400).json({ error: "codigoBarras es obligatorio." });
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 50;
    const data = await detalleCodigo(inventarioId, codigoBarras, { page, pageSize });
    res.json(data);
  } catch (error) { next(error); }
}

export async function guardarIdentificacionCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.body?.inventarioId);
    const codigoBarras = String(req.body?.codigoBarras || "").trim();
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!codigoBarras) return res.status(400).json({ error: "codigoBarras es obligatorio." });
    const data = {
      referencia: req.body?.referencia ?? null,
      descripcion: req.body?.descripcion ?? null,
      item: req.body?.item ?? null,
      genero: req.body?.genero ?? null,
      estilo: req.body?.estilo ?? null,
      detalle1: req.body?.detalle1 ?? null,
      detalle2: req.body?.detalle2 ?? null,
      subGrupo: req.body?.subGrupo ?? null,
    };
    const codigoFuente = req.body?.codigoFuente ? String(req.body.codigoFuente).trim() : null;
    const modalidad = req.body?.modalidad === "copia" ? "copia" : "manual";
    const saved = await guardarIdentificacion(req.usuario, inventarioId, codigoBarras, data, modalidad, codigoFuente);
    res.json(saved);
  } catch (error) { next(error); }
}

export async function eliminarIdentificacionCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.body?.inventarioId || req.query?.inventarioId);
    const codigoBarras = String(req.body?.codigoBarras || req.query?.codigoBarras || "").trim();
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!codigoBarras) return res.status(400).json({ error: "codigoBarras es obligatorio." });
    const data = await eliminarIdentificacion(req.usuario, inventarioId, codigoBarras);
    res.json(data);
  } catch (error) { next(error); }
}

export async function eliminar(req, res, next) {
  try {
    const id = Number(req.params.id);
    const tipo = req.query?.tipo || req.body?.tipo;
    if (!Number.isInteger(id) || id <= 0)
      return res.status(400).json({ error: "Id de lectura invalido." });
    const data = await eliminarEscaneo(req.usuario, id, tipo);
    res.json(data);
  } catch (error) { next(error); }
}

export async function resumenZonaCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    const zonaId = Number(req.query.zonaId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!Number.isInteger(zonaId) || zonaId <= 0)
      return res.status(400).json({ error: "zonaId es obligatorio." });
    const data = await resumenZona(inventarioId, zonaId);
    res.json(data);
  } catch (error) { next(error); }
}

export async function sobrantesCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.query.inventarioId);
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    const data = await sobrantesPorInventario(inventarioId);
    res.json({ confirmaciones: data });
  } catch (error) { next(error); }
}

export async function guardarSobranteCtrl(req, res, next) {
  try {
    const inventarioId = Number(req.body?.inventarioId);
    const codigoBarras = String(req.body?.codigoBarras || "").trim();
    const cantidad = Number(req.body?.cantidad);
    const editId = req.body?.id ?? null;
    if (!Number.isInteger(inventarioId) || inventarioId <= 0)
      return res.status(400).json({ error: "inventarioId es obligatorio." });
    if (!codigoBarras) return res.status(400).json({ error: "codigoBarras es obligatorio." });
    const data = await guardarSobranteConfirmado(req.usuario, inventarioId, codigoBarras, cantidad, editId);
    res.json(data);
  } catch (error) { next(error); }
}

export async function eliminarSobranteCtrl(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id invalido." });
    const data = await eliminarSobranteConfirmado(req.usuario, id);
    res.json(data);
  } catch (error) { next(error); }
}

