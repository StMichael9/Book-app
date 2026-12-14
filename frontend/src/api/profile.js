import { apiRequest } from "./client.js";

const send = (method, body) => ({ method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const list = id => `/me/lists/${Number(id)}`;

export const getProfile = () => apiRequest("/me/profile");
export const updateProfile = changes => apiRequest("/me/profile", send("PATCH", changes));
export const getHandleSuggestion = () => apiRequest("/me/profile/handle-suggestion");
export const checkHandle = handle => apiRequest(`/me/profile/handle-available?h=${encodeURIComponent(handle)}`);
export const getStats = year => apiRequest(year ? `/me/stats?year=${Number(year)}` : "/me/stats");

export const getLists = bookId => apiRequest(bookId ? `/me/lists?book_id=${Number(bookId)}` : "/me/lists");
export const createList = name => apiRequest("/me/lists", send("POST", { name }));
export const getList = id => apiRequest(list(id));
export const updateList = (id, changes) => apiRequest(list(id), send("PATCH", changes));
export const deleteList = id => apiRequest(list(id), send("DELETE"));
export const addListBook = (id, bookId) => apiRequest(`${list(id)}/books`, send("POST", { book_id: bookId }));
export const removeListBook = (id, bookId) => apiRequest(`${list(id)}/books/${Number(bookId)}`, send("DELETE"));
export const orderList = (id, bookIds) => apiRequest(`${list(id)}/order`, send("PUT", { book_ids: bookIds }));

export const getPublicProfile = handle => apiRequest(`/u/${encodeURIComponent(handle)}`);
export const getPublicList = (handle, id) => apiRequest(`/u/${encodeURIComponent(handle)}/lists/${Number(id)}`);

// The bookcase (Part B contract, 13 Dec 2026): one hidden list per reader. Owner endpoints, then the visitor's paging.
export const getBookcase = (offset = 0, limit = 30) => apiRequest(`/me/bookcase?offset=${Number(offset)}&limit=${Number(limit)}`);
export const getBookcaseState = bookId => apiRequest(`/me/bookcase?book_id=${Number(bookId)}`);
export const addBookcaseBooks = bookIds => apiRequest("/me/bookcase/books", send("POST", { book_ids: bookIds }));
export const removeBookcaseBook = bookId => apiRequest(`/me/bookcase/books/${Number(bookId)}`, send("DELETE"));
export const pinBookcaseBook = (bookId, pinned) => apiRequest(`/me/bookcase/books/${Number(bookId)}/pin`, send("PUT", { pinned }));
export const getBookcaseCandidates = (offset = 0) => apiRequest(`/me/bookcase/candidates?offset=${Number(offset)}`);
export const getPublicBookcase = (handle, offset = 0) => apiRequest(`/u/${encodeURIComponent(handle)}/bookcase?offset=${Number(offset)}`);
