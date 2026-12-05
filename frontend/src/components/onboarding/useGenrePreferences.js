import { useEffect, useState } from "react";
import { getPreferences } from "../../api/preferences.js";
import { sharedRequest } from "../../api/requestCache.js";
import { useAuth } from "../../hooks/AuthContext.jsx";

// Whether the signed-in reader has saved any genre. null until known (or if the answer can't be had), so callers show nothing meanwhile.
export function useHasGenrePreferences() {
  const auth = useAuth();
  const [answer, setAnswer] = useState({ session: null, has: null });
  useEffect(() => {
    if (!auth.isAuthenticated) return undefined;
    let active = true;
    // Shared while in flight, so Home's two mounts (first-run and regular) cost one request.
    sharedRequest(`genre-prefs:${auth.sessionGeneration}`, getPreferences).then(list => { if (active) setAnswer({ session: auth.sessionGeneration, has: Array.isArray(list) && list.some(item => item?.tag?.type === "genre") }); }, () => {});
    return () => { active = false; };
  }, [auth.isAuthenticated, auth.sessionGeneration]);
  return answer.session === auth.sessionGeneration ? answer.has : null;
}
