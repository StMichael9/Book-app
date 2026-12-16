import { apiRequest } from "./client.js";

// Billing (backend/routes/billing.py). Admin-only until go-live: the server answers 404 to everyone else, and `can_buy` says which.
const send = (method, body) => ({ method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

export const getBilling = () => apiRequest("/me/billing");
export const getOffer = ({ product, interval, clubId }) =>
  apiRequest(`/me/billing/offer?product=${encodeURIComponent(product)}&interval=${encodeURIComponent(interval)}${clubId ? `&club_id=${Number(clubId)}` : ""}`);
export const startCheckout = ({ product, interval, clubId }) =>
  apiRequest("/me/billing/checkout", send("POST", { product, interval, us_buyer: true, ...(clubId ? { club_id: Number(clubId) } : {}) }));
export const openPortal = (options = {}) => apiRequest("/me/billing/portal", send("POST", options));
export const resumePlan = entitlement => apiRequest("/me/billing/resume", send("POST", { entitlement }));
export const switchClubPlan = (clubId, product, interval) => apiRequest(`/me/billing/club/${Number(clubId)}/switch`, send("POST", { product, interval }));
export const getPatronIdeas = () => apiRequest("/patron/ideas");
export const votePatronIdea = id => apiRequest(`/patron/ideas/${Number(id)}/vote`, send("POST"));
export const getPrices = () => apiRequest("/billing/prices", { skipRefresh: true });
