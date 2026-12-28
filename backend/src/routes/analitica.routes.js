import { Router } from "express";
import { autenticar, soloAdministradora } from "../middleware/auth.js";
import { inventarioActual } from "../controllers/analitica.controller.js";

const router = Router();
router.use(autenticar, soloAdministradora);

router.get("/inventario-actual", inventarioActual);

export default router;
