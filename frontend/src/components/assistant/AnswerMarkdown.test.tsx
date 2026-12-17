// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerMarkdown } from "./AnswerMarkdown";

const openUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

afterEach(cleanup);

describe("AnswerMarkdown", () => {
  it("renders tables, bold and lists", () => {
    const { container } = render(
      <AnswerMarkdown
        text={
          "You spent **$120**.\n\n- Food\n- Rent\n\n| Category | Spent |\n| --- | --- |\n| Food | $80 |"
        }
      />,
    );
    expect(screen.getByRole("table")).toBeTruthy();
    expect(container.querySelector("strong")?.textContent).toBe("$120");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("puts a table in a box that scrolls sideways", () => {
    render(<AnswerMarkdown text={"| A | B |\n| --- | --- |\n| 1 | 2 |"} />);
    expect(screen.getByRole("table").parentElement?.className).toContain("overflow-x-auto");
  });

  it("drops raw html and unsafe links", () => {
    const { container } = render(
      <AnswerMarkdown text={"<img src=x onerror=alert(1)> and [x](javascript:alert(1))"} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: "x" })).toBeNull();
    expect(screen.queryByRole("button", { name: "x" })).toBeNull();
    expect(container.textContent).toContain("x");
  });

  it("never loads an image, showing its description instead", () => {
    const { container } = render(
      <AnswerMarkdown text={"Look: ![net worth 52000](https://example.com/p.png?nw=52000)"} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("net worth 52000");
  });

  it("opens a web link in the browser", () => {
    render(<AnswerMarkdown text={"See [the IRS](https://www.irs.gov)."} />);
    fireEvent.click(screen.getByRole("button", { name: "the IRS" }));
    expect(openUrl).toHaveBeenCalledWith("https://www.irs.gov");
  });
});
