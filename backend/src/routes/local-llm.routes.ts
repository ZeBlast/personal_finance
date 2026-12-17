import { Router } from "express";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { chatWithLocalLlm, listLocalModels, type FetchLike } from "../services/local-llm.service.js";
import { getSettings } from "../services/settings.service.js";

const chatBodySchema = z
  .object({
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1).max(8000),
          })
          .strict(),
      )
      .min(1)
      .max(40),
  })
  .strict();

export function localLlmRoutes(db: AppDb, fetchImpl?: FetchLike): Router {
  const router = Router();

  router.get("/local-llm/models", async (req, res, next) => {
    try {
      const requestedUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
      const targetUrl = requestedUrl || getSettings(db).localLlmUrl;
      const result = await listLocalModels(targetUrl, fetchImpl);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/local-llm/chat", async (req, res, next) => {
    try {
      const body = chatBodySchema.parse(req.body);
      const result = await chatWithLocalLlm(db, body.messages, fetchImpl);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
