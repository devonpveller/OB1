// "Add to references…" (rwr-lib-saved-fid): the ONE button that puts a source or a claim on a document's references (its To place list)
// from the Library, whichever item is open: with a document locked it reads "Add to references" and adds at once to that document (named
// in the button's title); with none locked it reads "Add to references…" and the Library asks which document before anything is added.
// The Library owns what happens on a press (startAdd); this is only the button, so a source and a claim can never differ.
export function AddToReferences({ lockedTitle, disabled, whyId, onPress }: { lockedTitle: string | null; disabled: boolean; whyId?: string; onPress: () => void }) {
  return (
    <button type="button" data-testid="item-add" disabled={disabled} aria-describedby={whyId}
      title={lockedTitle ? `Adds to the references of ${lockedTitle}` : "Asks which document, then adds it to that document's references"}
      onClick={onPress}>{lockedTitle ? "Add to references" : "Add to references…"}</button>
  );
}
