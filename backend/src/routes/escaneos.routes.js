import { Router } from "express";
import { autenticar, soloAdministradora } from "../middleware/auth.js";
import { crear, detalleCodigoCtrl, detalleUsuario, detalleUsuarioZonaCtrl, detalleZonaCtrl, eliminar, eliminarSobranteCtrl, guardarIdentificacionCtrl, eliminarIdentificacionCtrl, guardarSobranteCtrl, novedades, recientes, resumen, resumenZonaCtrl, sobrantesCtrl } from "../controllers/escaneos.controller.js";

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
router.get("/sobrantes", soloAdministradora, sobrantesCtrl);
router.post("/sobrantes", soloAdministradora, guardarSobranteCtrl);
router.delete("/sobrantes/:id", soloAdministradora, eliminarSobranteCtrl);
router.delete("/:id", eliminar);

export default router;
