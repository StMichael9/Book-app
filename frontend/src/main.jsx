import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./index.css";
import App from "./components/ui-v2/BookvaneApp.jsx";
import { AuthProvider } from "./hooks/AuthContext.jsx";
import { UserBooksProvider } from "./hooks/UserBooksContext.jsx";
import { installAnalytics, startObservability } from "./observability.js";
import { installProblemReports } from "./problems.js";

// Both are no-ops unless their keys were set for this build.
startObservability().catch(() => {});
installAnalytics();
installProblemReports();

// The static summary in index.html is for crawlers that do not run JavaScript.
document.getElementById("static-landing")?.remove();
// Book pages served to crawlers carry their own JSON-LD; the app adds its own, so drop the server copy.
document.getElementById("bv-book-ld")?.remove();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <UserBooksProvider>
          <App />
        </UserBooksProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
