import { vistaPreviaCierre, finalizarInventario, obtenerInformeCierre } from "../services/cierre.service.js";

export async function vistaPrevia(req, res, next) {
  try {
    res.json(await vistaPreviaCierre(req.usuario, req.query.localId));
  } catch (error) { next(error); }
}

export async function finalizar(req, res, next) {
  try {
    res.json(await finalizarInventario(
      req.usuario,
      req.body?.inventarioId,
      req.body?.localId,
      req.body?.confirmarNovedadesPendientes === true,
    ));
  } catch (error) { next(error); }
}

export async function informe(req, res, next) {
  try {
    res.json(await obtenerInformeCierre(req.params.id));
  } catch (error) { next(error); }
}
