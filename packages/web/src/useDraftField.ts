import { useState } from "react";

export function useDraftField(sourceValue: string) {
  const [draftValue, setDraftValue] = useState(sourceValue);

  function updateDraft(nextValue: string) {
    setDraftValue(nextValue);
  }

  function commitDraft() {
  }

  return {
    draftValue,
    displayValue: draftValue,
    updateDraft,
    commitDraft,
  };
}
