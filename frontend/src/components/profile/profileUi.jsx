import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "../ui-v2/primitives.jsx";

// A plain request with a retry; nothing is cached across readers, so one account's pages never show in another's.
export function useLoad(load) {
  const run = useEffectEvent(load);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ attempt: -1, data: null, error: null });
  useEffect(() => {
    let active = true;
    run().then(data => { if (active) setState({ attempt, data, error: null }); }, error => { if (active) setState({ attempt, data: null, error }); });
    return () => { active = false; };
  }, [attempt]);
  const done = state.attempt === attempt;
  return { data: state.data, error: done ? state.error : null, loading: !done && !state.data, retry: () => setAttempt(value => value + 1),
    set: update => setState(previous => ({ ...previous, data: typeof update === "function" ? update(previous.data) : update })) };
}

export function Failed({ children = "We couldn’t load this just now.", retry }) {
  return <div className="bv-notice bv-notice--error"><p role="alert">{children}</p>{retry && <Button variant="secondary" onClick={retry}>Try again</Button>}</div>;
}

export function NotFound({ page }) {
  useEffect(() => { document.title = "Page not found · Bookvane"; }, []);
  return page;
}

// /profile and /u/* keep out of search results for as long as they are open.
export function useNoIndex() {
  useEffect(() => {
    const tag = document.createElement("meta");
    tag.name = "robots"; tag.content = "noindex";
    document.head.appendChild(tag);
    return () => tag.remove();
  }, []);
}
