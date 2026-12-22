import { Router } from "express";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { KEEP_LOADED_SECONDS, prepareLocalModel } from "../services/local-llm-server.js";
import {
  chatWithLocalLlm,
  listLocalModels,
  type ChatOptions,
  type FetchLike,
} from "../services/local-llm.service.js";
import { getSettings, isLoopbackHttpUrl } from "../services/settings.service.js";
import { AppError } from "../utils/errors.js";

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
    let body: z.infer<typeof chatBodySchema>;
    try {
      body = chatBodySchema.parse(req.body);
    } catch (err) {
      next(err);
      return;
    }

    // With LM Studio, load the model with enough context first and keep it loaded afterwards.
    const settings = getSettings(db);
    const options: ChatOptions = {};
    const baseUrl = settings.localLlmUrl.replace(/\/+$/, "");
    if (settings.localLlmEnabled && settings.localLlmModel.trim() && isLoopbackHttpUrl(baseUrl)) {
      const ready = await prepareLocalModel(baseUrl, settings.localLlmModel.trim(), fetchImpl);
      if (ready.problem) console.warn(`Local AI: ${ready.problem}`);
      if (ready.server === "lmstudio") options.keepLoadedSeconds = KEEP_LOADED_SECONDS;
    }

    // A chat that asks for a stream gets the words as they are written, as server-sent events.
    if (!String(req.headers.accept ?? "").includes("text/event-stream")) {
      try {
        res.json(await chatWithLocalLlm(db, body.messages, fetchImpl, options));
      } catch (err) {
        next(err);
      }
      return;
    }

    const aborter = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) aborter.abort();
    });
    res.status(200);
    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", "no-cache");
    res.setHeader("x-accel-buffering", "no");
    res.flushHeaders();
    const send = (event: unknown) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      const result = await chatWithLocalLlm(db, body.messages, fetchImpl, {
        ...options,
        signal: aborter.signal,
        onEvent: send,
      });
      send({ type: "done", result });
    } catch (err) {
      send({
        type: "error",
        code: err instanceof AppError ? err.code : "local_llm_error",
        message:
          err instanceof AppError ? err.message : "Could not get a response from the local model.",
      });
    }
    res.end();
  });

  return router;
}
