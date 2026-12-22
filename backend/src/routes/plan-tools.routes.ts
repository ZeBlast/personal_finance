import { Router } from "express";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import { affordCheck } from "../services/afford.service.js";
import { MAX_FORECAST_DAYS } from "../services/forecast.service.js";
import { monthPlan } from "../services/month-plan.service.js";
import { outlookInputs } from "../services/outlook.service.js";
import { placesData } from "../services/places.service.js";
import {
  clearReview,
  listLookups,
  reviewLookup,
  type Geocoder,
} from "../services/geocode.service.js";
import { safetyNet } from "../services/safety-net.service.js";
import { getScenario } from "../services/scenario.service.js";
import { yearAhead } from "../services/year-ahead.service.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/**
 * The planning tools that read across the others: the safety net, can I afford it, the month
 * plan, the year ahead and the long-range outlook. Each only reads; nothing here changes data.
 * The Places map's address lookups are here too: those save the answers and the user's reviews.
 */
export function planToolsRoutes(db: AppDb, geocoder: Geocoder): Router {
  const router = Router();

  /** How many months the cash would cover essential spending. */
  router.get("/safety-net", (req, res) => {
    const q = z.object({ today: day.optional() }).parse(req.query);
    res.json(safetyNet(db, q));
  });

  /** Whether a purchase from the bank accounts fits on a day, the earliest day it does, or how to save for it. */
  router.get("/afford", (req, res) => {
    const q = z
      .object({
        amountMinor: z.coerce.number().int().min(1).max(100_000_000_000),
        date: day.optional(),
        bufferMinor: z.coerce.number().int().min(0).max(100_000_000_000).optional(),
        days: z.coerce.number().int().min(30).max(MAX_FORECAST_DAYS).optional(),
        today: day.optional(),
      })
      .parse(req.query);
    res.json(affordCheck(db, q));
  });

  /** A month's expected income next to everything it has to cover. */
  router.get("/month-plan", (req, res) => {
    const q = z
      .object({
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/, "Use YYYY-MM")
          .optional(),
        today: day.optional(),
      })
      .parse(req.query);
    res.json(monthPlan(db, q));
  });

  /** The next twelve months, with their lumpy costs. */
  router.get("/year-ahead", (req, res) => {
    const q = z
      .object({ today: day.optional(), scenario: z.coerce.number().int().positive().optional() })
      .parse(req.query);
    const adjustments =
      q.scenario === undefined ? undefined : getScenario(db, q.scenario).adjustments;
    res.json(yearAhead(db, { today: q.today, adjustments }));
  });

  /** What the long-range outlook starts from. */
  router.get("/outlook", (req, res) => {
    const q = z.object({ today: day.optional() }).parse(req.query);
    res.json(outlookInputs(db, q));
  });

  /** Purchases with where and when they happened, for the Places & rhythm page. */
  router.get("/places", (req, res) => {
    const q = z.object({ from: day, to: day }).parse(req.query);
    res.json(placesData(db, q));
  });

  /** Address lookups for the map: how far along, and what is left. */
  router.get("/geocode/status", (_req, res) => {
    res.json(geocoder.status());
  });

  /** Starts looking up the addresses left (one every two seconds), when lookups are turned on. */
  router.post("/geocode/start", async (_req, res) => {
    await geocoder.start();
    res.status(202).json(geocoder.status());
  });

  /** Forgets every saved answer so all addresses are looked up again (at most once a week). */
  router.post("/geocode/reset", (_req, res) => {
    geocoder.reset();
    res.json(geocoder.status());
  });

  /** The lookups made so far, for the user to check. */
  router.get("/geocode/lookups", (_req, res) => {
    res.json({ lookups: listLookups(db) });
  });

  /** The user's call on a lookup: right, wrong, or a position set by hand. */
  router.put("/geocode/lookups/review", (req, res) => {
    const body = z
      .object({
        key: z.string().min(1).max(500),
        verdict: z.enum(["right", "wrong", "moved"]),
        lat: z.number().min(-90).max(90).optional(),
        lon: z.number().min(-180).max(180).optional(),
      })
      .parse(req.body);
    const position =
      body.lat !== undefined && body.lon !== undefined
        ? { lat: body.lat, lon: body.lon }
        : undefined;
    reviewLookup(db, body.key, body.verdict, position);
    res.json({ lookups: listLookups(db) });
  });

  /** Takes a call back, so the server's answer stands again. */
  router.delete("/geocode/lookups/review", (req, res) => {
    const body = z.object({ key: z.string().min(1).max(500) }).parse(req.body);
    clearReview(db, body.key);
    res.json({ lookups: listLookups(db) });
  });

  /** Stops the lookups after the one in flight. */
  router.post("/geocode/stop", (_req, res) => {
    geocoder.stop();
    res.json(geocoder.status());
  });

  return router;
}
