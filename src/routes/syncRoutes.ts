import { Router } from "express";
import { SyncController } from "../controllers/SyncController";
import { authMiddleware } from "../middlewares/authMiddleware";
import { apiRateLimit, syncOperationsRateLimit, syncReadRateLimit } from "../middlewares/rateLimitMiddleware";

const router = Router();
const controller = new SyncController();

router.use(apiRateLimit);
router.use(authMiddleware);

router.post("/bootstrap", syncReadRateLimit, (req, res) => controller.bootstrap(req, res));
router.get("/changes", syncReadRateLimit, (req, res) => controller.changes(req, res));
router.post("/operations", syncOperationsRateLimit, (req, res) => controller.operations(req, res));
router.get("/conflicts", syncReadRateLimit, (req, res) => controller.listConflicts(req, res));
router.get("/conflicts/:id", syncReadRateLimit, (req, res) => controller.getConflict(req, res));
router.post("/conflicts/:id/resolve", syncOperationsRateLimit, (req, res) => controller.resolveConflict(req, res));

export default router;
