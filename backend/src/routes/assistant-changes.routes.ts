import { Router } from "express";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { applyProposal, cancelProposal, undoProposal } from "../services/assistant-changes.js";

const applyBody = z.object({ exclude: z.array(z.string().max(40)).max(1000).optional() }).strict();

/** Confirming, cancelling and undoing the changes the assistant suggests. Only the page calls these. */
export function assistantChangesRoutes(db: AppDb): Router {
  const router = Router();

  router.post("/assistant/changes/:id/apply", (req, res) => {
    const { exclude } = applyBody.parse(req.body ?? {});
    const { changed } = applyProposal(db, req.params["id"]!, exclude ?? []);
    res.json({ status: "applied", changed });
  });

  router.post("/assistant/changes/:id/cancel", (req, res) => {
    cancelProposal(req.params["id"]!);
    res.json({ status: "cancelled", changed: 0 });
  });

  router.post("/assistant/changes/:id/undo", (req, res) => {
    const { changed } = undoProposal(db, req.params["id"]!);
    res.json({ status: "undone", changed });
  });

  return router;
}
