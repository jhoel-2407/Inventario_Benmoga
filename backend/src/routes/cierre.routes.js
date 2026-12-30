import { Router } from "express";
import { autenticar, soloAdministradora } from "../middleware/auth.js";
import { vistaPrevia, finalizar, informe } from "../controllers/cierre.controller.js";

const router = Router();
router.use(autenticar, soloAdministradora);

router.get("/vista-previa", vistaPrevia);
router.post("/finalizar", finalizar);
router.get("/informe/:id", informe);

export default router;
