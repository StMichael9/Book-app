import { getSuggestions } from "../../api/clubs.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useRequest } from "../ui-v2/data.js";

// Whether the vote is open or has suggestions, for the Books tab (the same request as the section's first one, so it costs nothing extra).
export function useSuggestionsOpen(clubId, closes, version, enabled = true) {
  const auth = useAuth();
  const request = useRequest(() => getSuggestions(clubId), `club-suggestions:${clubId}:${auth.sessionGeneration}:${version}:0`, enabled);
  return { ready: Boolean(request.data) && !request.error, open: Boolean(closes) || (request.data?.items?.length || 0) > 0 };
}
