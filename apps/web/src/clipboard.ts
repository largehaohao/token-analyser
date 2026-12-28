/**
 * Copy text and report whether it worked, so no button claims "已复制" when the
 * clipboard is unavailable (insecure origin, denied permission).
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy selection copy.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const previous = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } finally {
      area.remove();
      // Selecting the helper moved focus; keyboard users expect it back.
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  } catch {
    return false;
  }
}
