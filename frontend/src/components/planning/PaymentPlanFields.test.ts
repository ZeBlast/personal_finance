import { describe, expect, it } from "vitest";
import { parsePlanDraft, planDraft } from "./PaymentPlanFields";

describe("a card's payment plan in a form", () => {
  it("shows a set amount as money, and nothing for the other plans", () => {
    expect(planDraft({ kind: "fixed", fixedMinor: 20_000 })).toEqual({
      kind: "fixed",
      fixed: "200.00",
    });
    expect(planDraft({ kind: "minimum", fixedMinor: null })).toEqual({
      kind: "minimum",
      fixed: "",
    });
  });

  it("reads the plan back, with an amount only for a set amount", () => {
    expect(parsePlanDraft({ kind: "full", fixed: "" }, "USD")).toEqual({
      kind: "full",
      fixedMinor: null,
    });
    expect(parsePlanDraft({ kind: "minimum", fixed: "50" }, "USD")).toEqual({
      kind: "minimum",
      fixedMinor: null,
    });
    expect(parsePlanDraft({ kind: "fixed", fixed: "$1,250.50" }, "USD")).toEqual({
      kind: "fixed",
      fixedMinor: 125_050,
    });
  });

  it("asks for an amount when a set amount has none", () => {
    expect(parsePlanDraft({ kind: "fixed", fixed: "" }, "USD")).toHaveProperty("error");
    expect(parsePlanDraft({ kind: "fixed", fixed: "0" }, "USD")).toHaveProperty("error");
    expect(parsePlanDraft({ kind: "fixed", fixed: "lots" }, "USD")).toHaveProperty("error");
  });
});
