import { AlertCircle } from "lucide-react";
import { EmptyState } from "../ui-v2/primitives.jsx";
import { Button } from "./Button.jsx";

// Block 11: the shared EmptyState in one shape: a 24px line icon in a soft medallion, a title, one plain line and at most one action
// (text or secondary). Left-aligned in a section, centred when it is the whole page. The error variant keeps the shape, puts role="alert"
// on the line and offers "Try again".
export function Empty({ title, children, action, page = false, error = false, onRetry, icon }) {
  const act = error ? <Button kind="secondary" size="compact" onClick={onRetry}>Try again</Button> : action;
  return <EmptyState className={`bvb-empty${page ? " bvb-empty--page" : ""}${error ? " bvb-empty--error" : ""}`} title={title} error={error} icon={icon || (error ? AlertCircle : undefined)} action={act}>{children}</EmptyState>;
}
