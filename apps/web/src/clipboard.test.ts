import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

function stubDocument(execCommand: () => boolean) {
  const area = { style: {}, setAttribute() {}, select() {}, remove: vi.fn() };
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", {
    activeElement: null,
    createElement: () => area,
    body: { appendChild() {} },
    execCommand,
  });
  return area;
}

afterEach(() => vi.unstubAllGlobals());

describe("copyText", () => {
  it("uses the clipboard API", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyText("a")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("a");
  });

  it("falls back when the API refuses, and reports a failed fallback", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
    const ok = stubDocument(() => true);
    await expect(copyText("a")).resolves.toBe(true);
    expect(ok.remove).toHaveBeenCalled();

    const failed = stubDocument(() => { throw new Error("blocked"); });
    await expect(copyText("a")).resolves.toBe(false);
    expect(failed.remove).toHaveBeenCalled();
  });
});
