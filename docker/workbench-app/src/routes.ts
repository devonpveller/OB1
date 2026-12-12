// The route table: what the left menu lists and what each path opens. A screen that is not built yet
// carries the phase of the build plan that delivers it, and says so (Placeholder). A built screen is its
// entry's `screen` (rwr-docs-list): App.tsx renders `screen` when there is one, else the Placeholder, so a
// later item adds its screen with ONE change here (`screen: X` on its entry, plus the import); the menu,
// App.tsx and the other entries do not change.
import type { ComponentType } from "react";
import type { Route } from "./lib/router";
import { Home } from "./screens/home/Home";
import { Documents } from "./screens/documents/Documents";
import { DocumentScreen, LegacyDocument } from "./screens/documents/DocumentScreen";
import { Review } from "./screens/review/Review";
import { Imports } from "./screens/imports/Imports";
import { StartResearch } from "./screens/research-start/StartResearch";
import { Research } from "./screens/research/Research";
import { Ideas } from "./screens/ideas/Ideas";
import { RemovalsScreen } from "./screens/removals/Removals";
import { CleanupScreen } from "./screens/cleanup/Cleanup";
import { Settings } from "./screens/settings/Settings";
import { Library } from "./screens/library/Library";
import { Voices } from "./screens/voices/Voices";
import { Chat } from "./screens/chat/Chat";
import { Podcasts } from "./screens/podcasts/Podcasts";
import { YourDataScreen } from "./screens/your-data/YourDataScreen";

export type Group = "everywhere" | "housekeeping";
// What every screen is given. `params` holds the route's `:name` segments, decoded (so /documents/d/:ref with
// /documents/d/e0000000-... gives ref = "e0000000-..."; the old /documents/:id form carries a path). `subject` is the signed-in person once the
// shell knows it (null until then); `whoAnswered` is true once whoami has answered, with a person or without.
export type ScreenProps = { route: Route; params: Record<string, string>; subject: string | null; whoAnswered: boolean };
export type RouteDef = {
  path: string;
  label: string;
  group?: Group;
  phase: number;
  will: string; // one plain sentence: what the screen will do
  inMenu: boolean;
  under?: string; // a screen with no menu entry of its own: the menu entry it is reached from (that entry shows as current)
  screen?: ComponentType<ScreenProps>; // the built screen; absent = the "coming in phase N" placeholder
};

export const ROUTES: RouteDef[] = [
  { path: "/", label: "Home", group: "everywhere", phase: 0, will: "Ask the library, pick up where you left off, and see what is running.", inMenu: true, screen: Home },
  { path: "/research", label: "Research", group: "everywhere", phase: 3, will: "Every research run as a tree of questions and branches.", inMenu: true, screen: Research },
  { path: "/chat", label: "Chat", group: "everywhere", phase: 4, will: "Chat about everything, a document, an idea or a research run.", inMenu: true, screen: Chat },
  { path: "/documents", label: "Documents", group: "everywhere", phase: 1, will: "Your documents in folders: open, archive, restore.", inMenu: true, screen: Documents },
  { path: "/ideas", label: "Ideas", group: "everywhere", phase: 4, will: "Capture an idea and refine it with its sources.", inMenu: true, screen: Ideas },
  { path: "/podcasts", label: "Podcasts", group: "everywhere", phase: 3, will: "Your episodes and the live discussions.", inMenu: true, screen: Podcasts },
  { path: "/cast", label: "Cast and voices", phase: 7, will: "Your presenters, teams and formats, and how each one sounds.", inMenu: false, under: "/settings", screen: Voices },
  { path: "/library", label: "Library", group: "everywhere", phase: 2, will: "Sources and claims: browse, check quality, add to a document.", inMenu: true, screen: Library },
  { path: "/imports", label: "Imports", group: "housekeeping", phase: 5, will: "Bring links and files in, and see what happened to each.", inMenu: true, screen: Imports },
  { path: "/removals", label: "What's shifting", group: "housekeeping", phase: 5, will: "What was removed, when, and why.", inMenu: true, screen: RemovalsScreen },
  { path: "/cleanup", label: "Cleanup", phase: 5, will: "Sources waiting to be cleaned up.", inMenu: false, under: "/removals", screen: CleanupScreen },
  { path: "/your-data", label: "Your data", phase: 6, will: "Export everything that is yours as a zip and download it.", inMenu: false, under: "/settings", screen: YourDataScreen },
  { path: "/settings", label: "Settings", group: "housekeeping", phase: 6, will: "Your account, privacy and preferences.", inMenu: true, screen: Settings },
  // not in the menu
  { path: "/library/for-document", label: "Library", phase: 2, will: "Sources and claims chosen for the document you have locked.", inMenu: false, screen: Library },
  { path: "/library/saved", label: "Library", phase: 2, will: "Your reading list and favourites.", inMenu: false, screen: Library },
  { path: "/library/insights", label: "Library", phase: 8, will: "What the library has learned across your documents.", inMenu: false, screen: Library },
  { path: "/library/private", label: "Library", phase: 2, will: "Your private claims, and your email and podcast sources: only you can see them.", inMenu: false, screen: Library },
  { path: "/documents/d/:ref", label: "Document", phase: 1, will: "The writing surface, with its references, topics and history.", inMenu: false, screen: DocumentScreen },
  { path: "/documents/d/:ref/review", label: "Review", phase: 1, will: "Look over a proposed change part by part and merge what you accepted as a new version.", inMenu: false, screen: Review },
  { path: "/documents/d/:ref/review/:id", label: "Review", phase: 1, will: "Look over a proposed change part by part and merge what you accepted as a new version.", inMenu: false, screen: Review },
  // an old /documents/<path> address: resolved to the id form and replaced (no path left in history)
  { path: "/documents/:id", label: "Document", phase: 1, will: "The writing surface, with its references, topics and history.", inMenu: false, screen: LegacyDocument },
  { path: "/research/start", label: "Start research", phase: 3, will: "Ask a question and choose how deep the run goes.", inMenu: false, screen: StartResearch },
];
export const OVERVIEW_PATH = "/what-moved-where";

export function matchRoute(path: string): RouteDef | "overview" | null {
  if (path === OVERVIEW_PATH) return "overview";
  const seg = path.split("/").filter(Boolean);
  for (const r of ROUTES) {
    const rs = r.path.split("/").filter(Boolean);
    if (rs.length === seg.length && rs.every((s, i) => s.startsWith(":") || s === seg[i])) return r;
  }
  return null;
}

// The `:name` segments of a matched route, decoded (the router decodes each segment once, after the split).
export function routeParams(def: RouteDef, route: Route): Record<string, string> {
  const out: Record<string, string> = {};
  def.path.split("/").filter(Boolean).forEach((s, i) => { if (s.startsWith(":")) out[s.slice(1)] = route.segments[i] ?? ""; });
  return out;
}

// Which menu entry is current: the entry whose path is the route, or a parent of it.
export function activeMenuPath(path: string): string | null {
  if (path === OVERVIEW_PATH) return OVERVIEW_PATH;
  for (const r of ROUTES) if (r.under && (path === r.path || path.startsWith(r.path + "/"))) return r.under;
  let best: string | null = null;
  for (const r of ROUTES) {
    if (!r.inMenu) continue;
    const on = r.path === "/" ? path === "/" : path === r.path || path.startsWith(r.path + "/");
    if (on && (best === null || r.path.length > best.length)) best = r.path;
  }
  return best;
}
