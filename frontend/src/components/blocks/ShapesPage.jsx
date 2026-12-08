import AdminGate from "./AdminGate.jsx";
import Shapes from "./Shapes.jsx";
import "../../styles/ui-v2/shapes.css";

// Admin-only: the five approved page shapes as compositions of the blocks, with fixture data.
export default function ShapesPage({ notFound }) {
  return <AdminGate notFound={notFound} title="Page shapes"><p className="bvb-gallery-note">Admin-only. The five approved page shapes (Book, Club, List, Settings, Sheet), built only from the blocks, with sample data.</p><Shapes /></AdminGate>;
}
