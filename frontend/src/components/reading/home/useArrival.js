import { useState } from "react";

// Home's secondary sections render nothing until their data is here (Michael, 6 Dec 2026: no blank rows). This says whether the
// section arrived after the page first drew, so it fades in (CSS .bv-arrive, about 200ms, none with reduced motion). A section that
// was already there on the first draw (a revisit painted from the request cache) gets no fade at all.
export function useArrival(ready) {
  const [waited] = useState(() => !ready);
  return ready && waited ? "bv-arrive" : "";
}
