import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { getAdminOverview } from "../../api/admin.js";
import "../../styles/ui-v2/blocks.css";

// The gate for the admin-only design pages: the same check as /admin (a reader, or anyone signed out, gets the normal not-found page),
// noindex while open, and nothing renders until the check has answered.
function useNoindex() {
  useEffect(() => {
    let node = document.head.querySelector('meta[name="robots"]');
    const created = !node, previous = node?.getAttribute("content");
    if (!node) { node = document.createElement("meta"); node.setAttribute("name", "robots"); document.head.appendChild(node); }
    node.setAttribute("content", "noindex, nofollow");
    return () => { if (created) node.remove(); else if (previous == null) node.removeAttribute("content"); else node.setAttribute("content", previous); };
  }, []);
}

export default function AdminGate({ notFound, title, children }) {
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
  if (status !== 200) return <section className="bv-container" aria-busy="true" />;
  return <section className="bv-container bvb-root" data-testid="blocks-gallery"><h1>{title}</h1>
    <nav className="bvb-gallery-nav" aria-label="Design pages"><Link to="/admin/blocks" className="bvb-chip bvb-tap">Blocks</Link><Link to="/admin/blocks/shapes" className="bvb-chip bvb-tap">Page shapes</Link></nav>
    {children}</section>;
}
