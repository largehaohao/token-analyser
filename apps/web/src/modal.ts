/**
 * Page-wide shortcuts must not act behind a modal dialog: the page is inert, so
 * the change would happen where the person cannot see it.
 */
export function isModalOpen(): boolean {
  return document.querySelector("dialog[open]") != null;
}
