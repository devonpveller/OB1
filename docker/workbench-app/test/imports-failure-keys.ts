// The server sentences the Imports screen maps to its own words (imports-data.ts FAILURE_KIND), exported for the drift test.
import { failureKind, type Job } from "../src/screens/imports/imports-data";
const ALL = [
  "the link was refused: not a public web address", "not a web page, PDF or YouTube video", "the link is not the content type chosen for it", "the link redirects too many times",
  "the page answered with an error", "the video has no transcript that can be read", "the page or file is too large", "no readable text in it", "the file could not be read", "the file is gone; add it again",
  "the link could not be checked: the address lookup did not answer",
  "the page could not be reached", "the page did not answer in time", "the page could not be fetched", "the research service is not answering", "the research service could not fetch it", "it could not be held in the refinery",
];
// a sentence is "known" when the screen gives it a place of its own; the generic one maps to "server" like an unknown sentence does
export const FAILURE_TEXT_KEYS = ALL.filter((e) => failureKind({ error: e } as Job) !== "server" || ["the research service is not answering", "the research service could not fetch it", "it could not be held in the refinery"].includes(e));
