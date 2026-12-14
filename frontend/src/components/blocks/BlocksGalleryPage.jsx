import AdminGate from "./AdminGate.jsx";
import Gallery from "./Gallery.jsx";

// Admin-only gallery of the building blocks: gated like /admin, lazy-loaded (readers never download it) and noindex.
export default function BlocksGalleryPage({ notFound }) {
  return <AdminGate notFound={notFound} title="Blocks"><p className="bvb-gallery-note">Admin-only gallery of the thirteen building blocks and the three profile pieces, in light and dark. Not shown to readers.</p><Gallery /></AdminGate>;
}
