import { useEffect, useState } from "react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { getAdminOverview } from "../../api/admin.js";

// Admin-only gallery of the building blocks. The blocks themselves arrive with the approved mock; this is the gated, lazy, noindex shell.
function useNoindex() {
  useEffect(() => {
    let node = document.head.querySelector('meta[name="robots"]');
    const created = !node, previous = node?.getAttribute("content");
    if (!node) { node = document.createElement("meta"); node.setAttribute("name", "robots"); document.head.appendChild(node); }
    node.setAttribute("content", "noindex, nofollow");
    return () => { if (created) node.remove(); else if (previous == null) node.removeAttribute("content"); else node.setAttribute("content", previous); };
  }, []);
}

export default function BlocksGalleryPage({ notFound }) {
  useNoindex();
  const auth = useAuth();
  const signedIn = !auth.isLoading && auth.isAuthenticated;
  const [status, setStatus] = useState(null);
  useEffect(() => {
    if (!signedIn) return undefined;
    let active = true;
    getAdminOverview().then(() => { if (active) setStatus(200); }, error => { if (active) setStatus(error?.status || 500); });
    return () => { active = false; };
  }, [signedIn]);
  const denied = !auth.isLoading && (!auth.isAuthenticated || [401, 403, 404].includes(status));
  useEffect(() => { if (denied) document.title = "Page not found · Bookvane"; }, [denied]);
  if (denied) return notFound;
  return <section className="bv-container" data-testid="blocks-gallery"><h1>Blocks</h1></section>;
}
