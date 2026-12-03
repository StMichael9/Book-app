import { apiRequest } from "./client.js";

// Private taste signal: the books a new reader tapped as enjoyed. Adds only; sent once, on "Show my books".
export const saveTaste = bookIds => apiRequest("/me/taste", { method: "POST", body: JSON.stringify({ book_ids: bookIds }) });
// The For you row on Home: { items: [{ book, reason }], has_preferences }.
export const getForYou = (limit = 20) => apiRequest(`/me/for-you?limit=${limit}`);
