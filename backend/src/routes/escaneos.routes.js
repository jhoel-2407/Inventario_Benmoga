import { Router } from "express";
import { autenticar, soloAdministradora } from "../middleware/auth.js";
import { crear, clasificacionesCtrl, detalleCodigoCtrl, detalleUsuario, detalleUsuarioZonaCtrl, detalleZonaCtrl, eliminar, eliminarClasificacionCtrl, guardarClasificacionCtrl, guardarIdentificacionCtrl, eliminarIdentificacionCtrl, novedades, recientes, resumen, resumenZonaCtrl } from "../controllers/escaneos.controller.js";

const router = Router();
router.use(autenticar);

router.post("/", crear);
router.get("/recientes", recientes);
router.get("/resumen-mio", resumen);
router.get("/novedades", novedades);
router.get("/usuario", detalleUsuario);
router.get("/usuario-zona", detalleUsuarioZonaCtrl);
router.get("/zona", soloAdministradora, detalleZonaCtrl);
router.get("/zona-resumen", soloAdministradora, resumenZonaCtrl);
router.get("/codigo", soloAdministradora, detalleCodigoCtrl);
router.post("/identificar", soloAdministradora, guardarIdentificacionCtrl);
router.delete("/identificar", soloAdministradora, eliminarIdentificacionCtrl);
router.get("/clasificaciones", soloAdministradora, clasificacionesCtrl);
router.post("/clasificar", soloAdministradora, guardarClasificacionCtrl);
router.delete("/clasificacion/:id", soloAdministradora, eliminarClasificacionCtrl);
router.delete("/:id", eliminar);

export default router;
