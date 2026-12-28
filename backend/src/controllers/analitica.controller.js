import { analiticaInventarioActivo } from "../services/analitica.service.js";

export async function inventarioActual(req, res, next) {
  try {
    const localIdParam = req.query.localId ? Number(req.query.localId) : null;
    res.json(await analiticaInventarioActivo(localIdParam));
  } catch (error) { next(error); }
}
