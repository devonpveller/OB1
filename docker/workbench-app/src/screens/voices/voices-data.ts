// What the Cast and voices screen reads and writes (rwr-voices). Every call goes through lib/api.ts (the one door) for the
// subject the server resolves: this code never names a user, and a presenter's text, notes or a team's name is never written to
// storage, the page title, a URL or the browser log. Anything that is not the caller's own row is one answer here ("not
// available"): the server gives the same 404 for a missing id, someone else's row and a malformed id.
//
// Only the caller's own rows are asked for (the server's default scope, always sent as scope=mine): the shared pool is the
// share item's. Nothing here asks for a model route (the server has none: phase J), a pitch (the voice engine has none) or a
// user: a field the screen shows is a field the server stores.
import { api, ApiError, blob } from "../../lib/api";
import { isLost } from "../../lib/lost-answer";

export const LIMIT = 500;
const enc = encodeURIComponent;
const CAST = "/workbench/contract/cast";

export type Voice = { id: string; route: string; voice: string; speed: number; usedBy: { id: string; name: string }[] };
export type Grounding = { kind: string; ref: string; label: string; private: boolean };
export type Presenter = {
  id: string; name: string; personality: string; backstory: string; language: string; role: string; focus: string; stance: string; tone: string;
  speakingStyle: string; systemPrompt: string; promptMode: string; notes: string; lastNotes: string; lastNotesAt: string; lastDigest: string; lastDigestAt: string; voice: { id: string; route: string; voice: string; speed: number };
  grounded: Grounding[]; teams: { id: string; name: string }[]; origin: string;
};
export type Team = { id: string; name: string; description: string; members: { presenterId: string; name: string }[]; userSeat: number; formats: { id: string; name: string }[]; origin: string };
export type Format = {
  id: string; name: string; description: string; teamId: string; teamName: string; briefing: string; segments: number; language: string; scriptRoute: string;
  kind: string; useFor: string[]; isDefault: boolean; origin: string;
};
export type Listed<T> = { rows: T[]; total: number };

// The Kokoro voices the voice engine ships (the engine, not the database, owns this catalogue). A voice the engine does not
// have fails at the sample, with a plain sentence; a voice a presenter already has that is not listed is kept as its own choice.
export const KOKORO_VOICES: { group: string; ids: string[] }[] = [
  { group: "American, female", ids: ["af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky"] },
  { group: "American, male", ids: ["am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa"] },
  { group: "British, female", ids: ["bf_alice", "bf_emma", "bf_isabella", "bf_lily"] },
  { group: "British, male", ids: ["bm_daniel", "bm_fable", "bm_george", "bm_lewis"] },
];

// ---- voices in words (rwr-voices-pickers-r2). WHERE A READABLE NAME COMES FROM: the server gives only the engine's id for a voice
// (cast voices: `voice: "af_heart"`; there is no voice catalogue route and no display name anywhere in the workbench server), so a name
// can only come from the id itself. Kokoro's ids are a documented shape: accent letter, gender letter, "_", the voice's own name
// (af_heart = American English, female, "Heart"). voiceName() reads that shape with the one table below, so a voice the engine adds later
// is named without a code change; an id that does not fit the shape (or an accent letter not in the table) is shown as its id and is
// listed by unknownVoices() (test/voices-pickers.test.tsx fails on any id the screen offers that is not named). What the canvas adds
// after the accent and gender ("warm", "bright", "calm") has no source anywhere, so it is not shown (findings: gap G1).
export const VOICE_ACCENTS: Record<string, string> = { a: "US", b: "British", e: "Spanish", f: "French", h: "Hindi", i: "Italian", j: "Japanese", p: "Portuguese", z: "Chinese" };
export const VOICE_GENDERS: Record<string, string> = { f: "female", m: "male" };
export type VoiceWords = { name: string; accent: string; gender: string; note: string };
export function voiceName(id: string): VoiceWords | null {
  const m = /^([a-z])([fm])_([a-z][a-z0-9]*)$/.exec(id);
  if (!m || !VOICE_ACCENTS[m[1]]) return null;
  const accent = VOICE_ACCENTS[m[1]], gender = VOICE_GENDERS[m[2]];
  return { name: m[3].charAt(0).toUpperCase() + m[3].slice(1), accent, gender, note: `${accent} ${gender}` };
}
/** how a voice reads on screen: "Heart (US female)", or the id itself when it cannot be named */
export const voiceWords = (id: string): string => { const w = voiceName(id); return w ? `${w.name} (${w.note})` : id; };
/** the ids (of those given) that have no name: shown as themselves, and the test lists them */
export const unknownVoices = (ids: string[]): string[] => ids.filter((id) => voiceName(id) === null);
/** the voices the screen offers, grouped by accent in the order the engine lists them, each with its name in words */
export function voiceChoices(): { v: string; text: string; note: string; group: string }[] {
  return KOKORO_VOICES.flatMap((g) => g.ids).map((id) => {
    const w = voiceName(id);
    return { v: id, text: w ? w.name : id, note: w ? w.note : "", group: w ? w.accent : "Other" };
  });
}

// ---- fixed sets (the canvas's p.roles, p.stances, p.tones, styleDD, langDD, p.speeds, segDD, focusDD). A value written is the choice's
// own words, exactly as the free-text box wrote it before: no key, no code. A value saved earlier that is not here stays as its own choice.
export const ROLES = ["Host", "Builder", "Argues the other side", "Guest", "Solo"];
export const STANCES = ["Supportive", "Neutral", "Sceptical"];
export const TONES = ["Calm", "Lively", "Sharp"];
export const SPEAKING_STYLES: { v: string; note: string }[] = [
  { v: "Plain and short", note: "few words" }, { v: "Explains with examples", note: "default" }, { v: "Asks questions", note: "draws others out" }, { v: "Storyteller", note: "anecdotes" },
];
export const LANGUAGES = ["en-US", "en-GB"];
export const SPEEDS: { v: number; text: string }[] = [
  { v: 0.8, text: "0.8×" }, { v: 0.9, text: "0.9×" }, { v: 1, text: "1.0×" }, { v: 1.1, text: "1.1×" }, { v: 1.25, text: "1.25×" },
];
/** a typed or stored speed as the key the segments use ("1.0" and "1" are the same speed); anything that is not a number stays as it is */
export const speedKey = (s: string): string => { const n = Number(s); return s.trim() !== "" && Number.isFinite(n) ? String(n) : s; };
export const speedWord = (s: string): string => (s.trim() !== "" && Number.isFinite(Number(s)) ? `${s.trim()}×` : s);
// segments: the canvas's four counts, and nothing about minutes (operator, 2026-12-22: the length depends on how much there is to say); any other stored count is its own choice
export const SEGMENT_CHOICES: { v: number }[] = [{ v: 3 }, { v: 5 }, { v: 7 }, { v: 9 }];
export const SEGMENTS_HINT = "A segment is one topic, or part of one. How long the episode runs depends on how much there is to say.";
export const segmentsWord = (v: string): string => (v.trim() === "1" ? "1 segment" : `${v} segments`);
export const FOCUS_CHOICES = ["Hardware", "Costs", "Risks", "Software", "Privacy", "Your documents", "Summing up", "History and context"];
export const FOCUS_MAX = 1000;
// Focus is ONE stored text (max 1000 characters), the focuses joined with ", ". Splitting on the exact ", " and joining on it again gives the
// stored text back byte for byte, so opening a presenter never changes its focus; only a chip added or removed does.
// A focus the person TYPES may itself hold a comma and a space ("supply chain, pricing"): left as it is it would come back as two chips. It is
// stored with a no-break space after the comma (",\u00A0"), which reads the same, is not the separator, and so comes back as ONE chip. Duplicates are
// found ignoring letter case and that space. A line break or control character is refused (the server refuses them too).
export const FOCUS_SEP = ", ";
export const focusParts = (s: string): string[] => (s === "" ? [] : s.split(FOCUS_SEP));
export const focusChips = (s: string): { text: string; at: number }[] => focusParts(s).map((text, at) => ({ text, at })).filter((c) => c.text.trim() !== "");
export const focusKey = (t: string): string => t.replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim().normalize("NFC").toLowerCase();
export const focusStore = (typed: string): string => typed.trim().replace(/, /g, ",\u00A0");
export const focusAdd = (s: string, add: string): string => (s.trim() === "" ? add : s.endsWith(FOCUS_SEP) ? s + add : s + FOCUS_SEP + add);
export const focusRemove = (s: string, at: number): string => focusParts(s).filter((_, i) => i !== at).join(FOCUS_SEP);
// why a typed focus cannot be added to the stored text `current` (null = it can); the limit is stated before it is reached (focusLeft)
export const focusLeft = (current: string): number => Math.max(0, FOCUS_MAX - current.length);
export function focusProblem(current: string, typed: string): string | null {
  const t = typed.trim();
  if (t === "") return "Type a focus first.";
  if (/[\u0000-\u001F\u007F]/.test(t)) return "A focus is one line: it cannot hold a line break or a control character.";
  if (focusChips(current).some((c) => focusKey(c.text) === focusKey(t))) return "That focus is already there.";
  const need = focusAdd(current, focusStore(t)).length - current.length;
  if (focusAdd(current, focusStore(t)).length > FOCUS_MAX) return `That does not fit: a focus can hold ${FOCUS_MAX} characters in all, and ${focusLeft(current)} are left (this needs ${need}).`;
  return null;
}
// the focuses already used on the presenters the person can see (the screen reads only their OWN: scope=mine, so another person's private
// presenter never reaches this), without the canvas's eight, each once ignoring letter case, in alphabetical order
export function usedFocuses(presenters: { focus: string }[]): string[] {
  const seen = new Set(FOCUS_CHOICES.map(focusKey));
  const out: string[] = [];
  for (const p of presenters) for (const c of focusChips(p.focus)) { const k = focusKey(c.text); if (!seen.has(k)) { seen.add(k); out.push(c.text); } }
  return out.sort((x, y) => x.localeCompare(y));
}
// the script model: the workbench has no read of the gateway's models (findings: gap G2), so it offers only names it already holds - the
// gateway names the person's own formats were saved with (the server accepted each) - and never invents one.
export const modelChoices = (formats: { scriptRoute: string }[]): string[] => [...new Set(formats.map((f) => f.scriptRoute).filter((r) => r !== ""))].sort();

// the LiteLLM route the voice engine is served under (inference/config/litellm/model_list/local.tts.yaml): used only for a person's FIRST voice
export const DEFAULT_ROUTE = "local-tts";
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;
export const MAX_SEATS = 26;
// the registries' keys (podcast_format_kinds, podcast_format_uses, podcast_prompt_modes), with what each means in a sentence
export const FORMAT_KINDS: { key: string; label: string; meaning: string }[] = [
  { key: "conversation", label: "Conversation", meaning: "the hosts talk it through together" },
  { key: "briefing", label: "Briefing", meaning: "a short run through the points" },
  { key: "debate", label: "Debate", meaning: "the hosts take sides" },
  { key: "interview", label: "Interview", meaning: "one host asks, the others answer" },
];
// the order the canvas draws the kinds in (the registry's own order, above, is the drift test's)
export const KINDS_SHOWN = ["conversation", "interview", "debate", "briefing"];
export const FORMAT_USES: { key: string; label: string }[] = [
  { key: "daily", label: "the daily episode" }, { key: "research", label: "a research run" }, { key: "document", label: "a document" }, { key: "discussion", label: "a live discussion" },
];

const str = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown, d = 0) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const pairs = (x: unknown) => arr(x).map((o: any) => ({ id: str(o?.id), name: str(o?.name) })).filter((o) => o.id);

// A 200 that is not the expected JSON (a login page, a wrong shape) is a FAILED read, never an empty list.
async function list<T>(kind: string, key: string, map: (r: any) => T): Promise<Listed<T>> {
  const { data } = await api("GET", `${CAST}/${kind}?scope=mine&limit=${LIMIT}`);
  if (!data || typeof data !== "object" || !Array.isArray((data as any)[key])) throw new Error("unexpected answer: no " + key);
  const rows = (data as any)[key].map(map).filter((r: any) => r.id);
  return { rows, total: Math.max(rows.length, num((data as any).total, rows.length)) };
}

export const mapVoice = (v: any): Voice => ({ id: str(v?.id), route: str(v?.route), voice: str(v?.voice), speed: num(v?.speed, 1), usedBy: pairs(v?.used_by) });
export const mapPresenter = (p: any): Presenter => ({
  id: str(p?.id), name: str(p?.name), personality: str(p?.personality), backstory: str(p?.backstory), language: str(p?.language), role: str(p?.role), focus: str(p?.focus),
  stance: str(p?.stance), tone: str(p?.tone), speakingStyle: str(p?.speaking_style), systemPrompt: str(p?.system_prompt), promptMode: str(p?.system_prompt_mode) || "built",
  notes: str(p?.notes), lastNotes: str(p?.last_episode_notes), lastNotesAt: str(p?.last_episode_notes_at), lastDigest: str(p?.last_digest_notes), lastDigestAt: str(p?.last_digest_notes_at), voice: { id: str(p?.voice?.id), route: str(p?.voice?.route), voice: str(p?.voice?.voice), speed: num(p?.voice?.speed, 1) },
  grounded: arr(p?.grounded_in).map((g: any) => ({ kind: str(g?.kind), ref: str(g?.ref), label: str(g?.label) || str(g?.ref), private: g?.private === true })),
  teams: pairs(p?.teams), origin: str(p?.origin),
});
export const mapTeam = (x: any): Team => ({
  id: str(x?.id), name: str(x?.name), description: str(x?.description),
  members: arr(x?.members).slice().sort((a: any, b: any) => num(a?.position) - num(b?.position)).map((m: any) => ({ presenterId: str(m?.presenter_id), name: str(m?.name) })),
  userSeat: num(x?.user_seat), formats: pairs(x?.formats), origin: str(x?.origin),
});
export const mapFormat = (f: any): Format => ({
  id: str(f?.id), name: str(f?.name), description: str(f?.description), teamId: str(f?.team_id), teamName: str(f?.team_name), briefing: str(f?.briefing),
  segments: num(f?.segments, 1), language: str(f?.language), scriptRoute: str(f?.script_route), kind: str(f?.kind), useFor: arr(f?.use_for).map(str),
  isDefault: f?.is_default === true, origin: str(f?.origin),
});

export const readVoices = () => list("voices", "voices", mapVoice);
export const readPresenters = () => list("presenters", "presenters", mapPresenter);
export const readTeams = () => list("teams", "teams", mapTeam);
export const readFormats = () => list("formats", "formats", mapFormat);

// ---- writes. Each answers one plain sentence; a refusal never speaks of anyone else.
export type Result<T = undefined> = { ok: true; message: string; row?: T } | { ok: false; message: string; notAvailable?: boolean; unknown?: true };
// What every write of this screen says when its outcome is not known: no answer in time, a dropped connection, or a 5xx (the app's own forwarder answers
// 502/503/504 when the workbench goes away during a request, and a 5xx of the workbench's own can come after the write). The screen reads the lists again.
export const LATE_WORDS = "The server did not answer in time, and the change may still have been saved. The lists are being read again: look there before you try again.";

// ONE decision for every write (create, update, delete, links, seat, default): it is REFUSED only when the workbench itself answered 4xx (or the app's own
// door refused the address, status 0: nothing was sent). A thrown error that is not an ApiError (a dropped connection) and any 5xx are UNKNOWN: the write may
// have happened, so the screen takes the time-out path (stamp, read the lists, keep the edits).
function refusal(e: unknown, fallback: string): { ok: false; message: string; notAvailable?: boolean; unknown?: true } {
  if (!(e instanceof ApiError) || isLost(e)) return { ok: false, message: LATE_WORDS, unknown: true };
  {
    const msg = str((e.body as any)?.error);
    if (e.status === 404) return { ok: false, message: "That is not available any more.", notAvailable: true };
    if (e.status === 409) return { ok: false, message: msg ? cap(msg) : "That is not possible right now." };
    if (e.status === 422) return { ok: false, message: msg ? cap(msg) : "One of those values is not accepted." };
    if (e.status === 400) return { ok: false, message: msg && msg !== "invalid request" ? cap(msg) : "One of those values is not accepted: check the fields and try again." };
  }
  return { ok: false, message: fallback };
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".");

async function write<T>(method: "POST" | "PATCH" | "DELETE", url: string, body: unknown, map: (r: any) => T, fallback: string, done: string): Promise<Result<T>> {
  try {
    const { data } = await api(method, url, body);
    return { ok: true, message: done, row: map(data) };
  } catch (e) { return refusal(e, fallback); }
}

export type PresenterFields = Partial<{
  name: string; personality: string; backstory: string; language: string; role: string; focus: string; stance: string; tone: string; speaking_style: string;
  system_prompt: string; system_prompt_mode: string; notes: string; voice_id: string;
}>;

export const createVoice = (b: { route: string; voice: string; speed: number }) => write("POST", `${CAST}/voices`, b, mapVoice, "Could not set up the voice. Try again.", "Voice set up.");
export const updateVoice = (id: string, b: { voice?: string; speed?: number }) => write("PATCH", `${CAST}/voices/${enc(id)}`, b, mapVoice, "Could not change the voice. Try again.", "Voice changed.");
export const deleteVoice = (id: string) => write("DELETE", `${CAST}/voices/${enc(id)}`, undefined, () => undefined, "Could not remove the voice.", "Voice removed.");

export const createPresenter = (b: PresenterFields & { name: string; voice_id: string }) => write("POST", `${CAST}/presenters`, b, mapPresenter, "Could not create the presenter. Try again.", "Presenter created.");
export const updatePresenter = (id: string, b: PresenterFields) => write("PATCH", `${CAST}/presenters/${enc(id)}`, b, mapPresenter, "Could not save the presenter. Try again.", "Saved.");
// "Notes from last episode": the episodes write them, the owner can only clear them (the server takes the empty text and nothing else).
export const clearLastEpisodeNotes = (id: string) => write("PATCH", `${CAST}/presenters/${enc(id)}`, { last_episode_notes: "" }, mapPresenter, "Could not clear the notes. Try again.", "Notes cleared.");
export const deletePresenter = (id: string) => write("DELETE", `${CAST}/presenters/${enc(id)}`, undefined, () => undefined, "Could not delete the presenter. Try again.", "Presenter deleted.");

export const createTeam = (b: { name: string; description?: string; members: string[]; user_seat: number }) => write("POST", `${CAST}/teams`, b, mapTeam, "Could not create the team. Try again.", "Team created.");
export const updateTeam = (id: string, b: { name?: string; description?: string; members?: string[]; user_seat?: number }) => write("PATCH", `${CAST}/teams/${enc(id)}`, b, mapTeam, "Could not save the team. Try again.", "Saved.");
export const deleteTeam = (id: string) => write("DELETE", `${CAST}/teams/${enc(id)}`, undefined, () => undefined, "Could not delete the team. Try again.", "Team deleted.");

export type FormatFields = Partial<{
  name: string; team_id: string; description: string; briefing: string; segments: number; language: string; script_route: string; kind: string; use_for: string[]; is_default: boolean;
}>;
export const createFormat = (b: FormatFields & { name: string; team_id: string }) => write("POST", `${CAST}/formats`, b, mapFormat, "Could not create the format. Try again.", "Format created.");
export const updateFormat = (id: string, b: FormatFields) => write("PATCH", `${CAST}/formats/${enc(id)}`, b, mapFormat, "Could not save the format. Try again.", "Saved.");
export const deleteFormat = (id: string) => write("DELETE", `${CAST}/formats/${enc(id)}`, undefined, () => undefined, "Could not delete the format. Try again.", "Format deleted.");

// ---- the sample: ONE request to the workbench's sample route (the workbench asks the podcast service, which speaks through the
// gateway). Never a direct address of a voice engine: lib/api.ts refuses anything that is not /workbench/*.
export type SampleResult = { ok: true; blob: Blob } | { ok: false; message: string };
export async function fetchSample(voiceId: string): Promise<SampleResult> {
  try {
    const r = await blob("POST", `${CAST}/voices/${enc(voiceId)}/sample`);
    if (!r.type.toLowerCase().startsWith("audio/") || r.blob.size === 0) return { ok: false, message: "The server did not send a sample. Try again." };
    return { ok: true, blob: r.blob };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) return { ok: false, message: "This voice is not available." };
      if (e.status === 503) return { ok: false, message: "Samples are not set up on this server yet." };
      if (e.status === 429) return { ok: false, message: "Wait a moment before the next sample." };
      if (e.status === 502) return { ok: false, message: "The voice engine did not answer. Try again in a moment." };
    }
    return { ok: false, message: "Could not get a sample. Try again." };
  }
}
