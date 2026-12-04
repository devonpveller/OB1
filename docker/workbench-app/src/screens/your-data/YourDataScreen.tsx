// The Your data screen's page frame (rwr-data-export): the heading, and the panel for the person the shell says is signed in. Until the shell
// knows who that is, nothing of any export is asked for.
import type { ScreenProps } from "../../routes";
import { YourData } from "./YourData";

export function YourDataScreen({ subject, whoAnswered }: ScreenProps) {
  return (
    <section className="screen" data-testid="your-data-screen">
      <h1>Your data</h1>
      {subject ? <YourData subject={subject} /> : <p className="meta" role="status">{whoAnswered ? "Sign in to export your data." : "Checking who you are..."}</p>}
    </section>
  );
}
