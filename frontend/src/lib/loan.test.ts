import { describe, expect, it } from "vitest";
import { loanPayment, parseRateToBps, termText } from "./loan";

describe("loan helpers", () => {
  it("works out the monthly payment the way the backend does", () => {
    expect(loanPayment(3_000_000, 650, 60)).toBe(58_699);
    expect(loanPayment(1_000, 0, 7)).toBe(143);
    expect(loanPayment(0, 650, 60)).toBe(0);
  });

  it("reads a typed rate", () => {
    expect(parseRateToBps("6.5")).toBe(650);
    expect(parseRateToBps("6.49%")).toBe(649);
    expect(parseRateToBps("0")).toBe(0);
    expect(parseRateToBps("")).toBeNull();
    expect(parseRateToBps("abc")).toBeNull();
    expect(parseRateToBps("101")).toBeNull();
  });

  it("says a term in years and months", () => {
    expect(termText(60)).toBe("5 years");
    expect(termText(30)).toBe("2 years 6 months");
    expect(termText(18)).toBe("1 year 6 months");
    expect(termText(1)).toBe("1 month");
  });
});
