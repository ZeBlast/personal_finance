// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { announceDataChanged } from "../lib/syncEvents";
import { fakeBackend } from "../test/fakeBackend";
import { useApi } from "./useApi";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Show({ path, name }: { path: string; name: string }) {
  const { data, loading, reload } = useApi<{ n: number }>(path);
  return (
    <div>
      <span data-testid={name}>{loading ? "loading" : String(data?.n)}</span>
      <button onClick={reload}>reload {name}</button>
    </div>
  );
}

const gets = (calls: Array<{ path: string }>, path: string): number =>
  calls.filter((c) => c.path === path).length;

describe("useApi", () => {
  it("makes one request for components showing the same path, and gives all of them the answer", async () => {
    const calls = fakeBackend({ "/thing": { n: 1 } });
    render(
      <>
        <Show path="/thing" name="a" />
        <Show path="/thing" name="b" />
        <Show path="/thing" name="c" />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("c").textContent).toBe("1"));
    expect(screen.getByTestId("a").textContent).toBe("1");
    expect(screen.getByTestId("b").textContent).toBe("1");
    expect(gets(calls, "/thing")).toBe(1);
  });

  it("shows the last answer at once when a path is shown again, and still loads a fresh one", async () => {
    let n = 1;
    const calls = fakeBackend({ "/thing": () => ({ n }) });
    const first = render(<Show path="/thing" name="a" />);
    await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("1"));
    first.unmount();

    n = 2;
    render(<Show path="/thing" name="a" />);
    // No loading state: the earlier answer is there from the first render.
    expect(screen.getByTestId("a").textContent).toBe("1");
    await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("2"));
    expect(gets(calls, "/thing")).toBe(2);
  });

  it("never shows one path's data for another", async () => {
    fakeBackend({ "/one": { n: 1 }, "/two": { n: 2 } });
    const view = render(<Show path="/one" name="a" />);
    await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("1"));
    view.rerender(<Show path="/two" name="a" />);
    expect(screen.getByTestId("a").textContent).toBe("loading");
    await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("2"));
  });

  it("loads again after the data changed, once for everyone, and not from a request begun before the change", async () => {
    let n = 1;
    let release: (() => void) | undefined;
    const calls = fakeBackend({ "/thing": () => ({ n }) });
    render(
      <>
        <Show path="/thing" name="a" />
        <Show path="/thing" name="b" />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("b").textContent).toBe("1"));

    // A request is under way (held back) when the data changes.
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await real(...args);
      if (!release) await new Promise<void>((resolve) => (release = resolve));
      return response;
    });
    act(() => screen.getByText("reload a").click());
    await waitFor(() => expect(release).toBeDefined());
    n = 2;
    act(() => announceDataChanged());
    release!();

    await waitFor(() => expect(screen.getByTestId("a").textContent).toBe("2"));
    expect(screen.getByTestId("b").textContent).toBe("2");
    // The first load, the reload, and one more after the change (not one per component).
    expect(gets(calls, "/thing")).toBe(3);
  });

  it("reload asks again and the answer reaches the others showing the same path", async () => {
    let n = 1;
    const calls = fakeBackend({ "/thing": () => ({ n }) });
    render(
      <>
        <Show path="/thing" name="a" />
        <Show path="/thing" name="b" />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("b").textContent).toBe("1"));
    n = 5;
    act(() => screen.getByText("reload a").click());
    await waitFor(() => expect(screen.getByTestId("b").textContent).toBe("5"));
    expect(screen.getByTestId("a").textContent).toBe("5");
    expect(gets(calls, "/thing")).toBe(2);
  });
});
