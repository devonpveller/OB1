// Which later items' screens are built, for the places that offer a link to one of them. A link to a screen that is not built is
// never shown: the flag is true only when the route table gives that route a screen (test/source.test.tsx holds the two together).
//   startResearchBuilt: the Start research dialog (rwr-start-research) - "Find a second source" opens it prefilled with a source.
export const startResearchBuilt = true;
//   discussionBuilt: "Discuss it" (rwr-disc-ui): hidden in Discover until the discussion items land. Flip it with the item that builds the screen.
export const discussionBuilt = false;
