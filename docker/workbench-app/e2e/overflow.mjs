// The ONE sideways-overflow scan the workbench e2e runs share (rw-e2e-sronly-404). It replaces the near-identical inline copies
// that lived in flags, coverage, cleanup, appearance and editor e2e, which all counted the app's visually hidden screen-reader
// labels (`.sr-only`: an absolute, clipped 1px box whose text is wider than the box) as overflow.
//
// Visually hidden is decided from the COMPUTED style and box, never from a class name: an element (or any ancestor of it up to
// <body>) that is position absolute/fixed, clips its overflow (overflow other than visible) and is a box of 1px by 1px or less.
// A real overflow, which a person can see, is none of those things and is still reported (overflow.e2e.mjs plants one).
//
//   import { overflowExpr } from "./overflow.mjs";
//   const bad = await ev(overflowExpr({ skip: ".cm-editor", scroll: "any" }));   // [] when nothing sticks out
//
// Options (all optional):
//   root    selector of the box that must contain its descendants (default "main")
//   skip    selector whose subtree is not scanned (an editor's own scroller)
//   scroll  which descendants whose scrollWidth passes their clientWidth count: "any", "visible" (overflow-x visible: the
//           content spills out, nobody scrolls it) or "scrolling" (a scroll box: a descendant that scrolls sideways at all);
//           false scans none (default "any")
//   edge    "right" or "both": a descendant's box passing the root's edge, by more than 1px, counts (default false)
//   page    also report the document scrolling sideways (default true)
//
// In the page this returns an array of strings, newest-first-truncated to 8; empty means clean.

/** Runs in the page. Kept as ONE self-contained function so it can be serialised with toString(). */
function scan(o) {
  const root = document.querySelector(o.root);
  const bad = [];
  if (!root) return ["no root " + o.root];
  const rr = root.getBoundingClientRect();
  // visually hidden: from computed style and box, for the element or any ancestor below <body>
  const hidden = (el) => {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if ((cs.position === "absolute" || cs.position === "fixed") && (cs.overflowX !== "visible" || cs.overflowY !== "visible")) {
        const b = n.getBoundingClientRect();
        if (b.width <= 1 && b.height <= 1) return true;
      }
    }
    return false;
  };
  if (root.scrollWidth > root.clientWidth + 1) bad.push(root.tagName + " " + root.scrollWidth + ">" + root.clientWidth);
  for (const e of root.querySelectorAll("*")) {
    if (o.skip && e.closest(o.skip)) continue;
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (hidden(e)) continue;
    const name = e.tagName + "." + String(e.className).slice(0, 40);
    if (o.scroll && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) {
      const vis = cs.overflowX === "visible";
      if (o.scroll === "any" || (o.scroll === "visible" && vis) || (o.scroll === "scrolling" && !vis)) bad.push(name + " " + e.scrollWidth + ">" + e.clientWidth);
    }
    if (o.edge && cs.position !== "fixed") {
      const b = e.getBoundingClientRect();
      if (b.width > 0 && (b.right > rr.right + 1 || (o.edge === "both" && b.left < rr.left - 1))) bad.push("edge " + name + " " + Math.round(b.right - rr.right));
    }
  }
  const d = document.documentElement;
  if (o.page && d.scrollWidth > d.clientWidth + 1) bad.push("page " + d.scrollWidth + ">" + d.clientWidth);
  return bad.slice(0, 8);
}

/** A Runtime.evaluate expression that returns the offences as an array of strings. */
export function overflowExpr(opts = {}) {
  const o = { root: "main", skip: null, scroll: "any", edge: false, page: true, ...opts };
  return `(${scan.toString()})(${JSON.stringify(o)})`;
}
