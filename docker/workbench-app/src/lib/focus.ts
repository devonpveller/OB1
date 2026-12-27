// ONE rule for moving the keyboard after something that took time (a Retry): it moves only when NOTHING holds it. A person who is typing, or who has gone to
// another control, keeps their place. "Nothing" is: no active element, or the page's body (where a browser puts it when the button that had it is disabled or removed).
export const focusIsFree = (): boolean => {
  const a = document.activeElement;
  return !a || a === document.body;
};
/** Give `el` the keyboard if nothing else holds it. */
export function focusIfFree(el: HTMLElement | null | undefined): void {
  if (el && focusIsFree()) el.focus();
}
