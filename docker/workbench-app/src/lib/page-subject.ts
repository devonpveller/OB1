// rwr-callers-subject: who this page is for, as the shell's whoami answered it (subject_sub). The settings callers outside the look and the
// Settings screen (the account state, kept queries, timeline span, documents sort, podcasts tab, insights, for-document, start data and the
// admin limits writes) send it as x-ob-expect-subject (lib/api.ts), so the server refuses a request (412 subject_changed) that the session
// now answers for someone else, before it reads or writes anything.
// null = nobody is known (signed out, not answered yet, service or unauthenticated paths): then no header is sent, exactly as before.
// App.tsx sets it while rendering (not in an effect), because a screen's own mount effect runs BEFORE its parent's.
let subject: string | null = null;
export function setPageSubject(next: string | null): void { subject = next; }
export const pageSubject = (): string | null => subject;
/** the api() options for a settings request made for the person on this page */
export const subjectOpts = (): { expectSubject: string | null } => ({ expectSubject: subject });
