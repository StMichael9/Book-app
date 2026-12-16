import { API_BASE_URL, apiRequest } from "./client.js";

// Book clubs (backend/routes/clubs.py). Every club answer is private to its members.
const send = (method, body) => ({ method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const club = id => `/clubs/${Number(id)}`;

export const listClubs = () => apiRequest("/me/clubs");
export const createClub = data => apiRequest("/me/clubs", send("POST", data));
export const joinClub = (token, displayName) => apiRequest("/me/clubs/join", send("POST", displayName ? { token, display_name: displayName } : { token }));
export const getInvitePreview = token => apiRequest(`/club-invites/${encodeURIComponent(token)}`, { skipRefresh: true });

export const getClub = id => apiRequest(club(id));
export const updateClub = (id, data) => apiRequest(club(id), send("PATCH", data));
export const deleteClub = id => apiRequest(club(id), send("DELETE"));
export const getMembers = id => apiRequest(`${club(id)}/members`);
export const setSharing = (id, shareProgress) => apiRequest(`${club(id)}/me`, send("PATCH", { share_progress: shareProgress }));
export const setMemberRole = (id, userId, role) => apiRequest(`${club(id)}/members/${encodeURIComponent(userId)}`, send("PATCH", { role }));
export const removeMember = (id, userId) => apiRequest(`${club(id)}/members/${encodeURIComponent(userId)}`, send("DELETE"));
export const leaveClub = (id, successorUserId) => apiRequest(`${club(id)}/leave`, send("POST", successorUserId ? { successor_user_id: successorUserId } : undefined));
export const transferClub = (id, userId) => apiRequest(`${club(id)}/transfer`, send("POST", { user_id: userId }));
export const getInviteByCode = code => apiRequest(`/club-invites/code/${encodeURIComponent(code)}`, { skipRefresh: true });

export const createInvite = id => apiRequest(`${club(id)}/invites`, send("POST", {}));
export const listInvites = id => apiRequest(`${club(id)}/invites`);
export const revokeInvite = (id, inviteId) => apiRequest(`${club(id)}/invites/${encodeURIComponent(inviteId)}`, send("DELETE"));

export const addClubBook = (id, data) => apiRequest(`${club(id)}/books`, send("POST", data));
export const deleteClubBook = (id, clubBookId) => apiRequest(`${club(id)}/books/${Number(clubBookId)}`, send("DELETE"));
export const updateClubBook = (id, clubBookId, data) => apiRequest(`${club(id)}/books/${Number(clubBookId)}`, send("PATCH", data));
export const advanceClubBook = (id, clubBookId, nextClubBookId) => apiRequest(`${club(id)}/books/${Number(clubBookId)}/advance`, send("POST", nextClubBookId != null ? { next_club_book_id: Number(nextClubBookId) } : {}));
// The reading plan is saved in one call: the end date and every checkpoint replace what was there, or nothing changes.
export const saveClubPlan = (id, clubBookId, data) => apiRequest(`${club(id)}/books/${Number(clubBookId)}/plan`, send("PUT", data));

export const getPosts = (id, clubBookId, before) => apiRequest(`${club(id)}/books/${Number(clubBookId)}/posts${before ? `?before=${Number(before)}` : ""}`);
export const createPost = (id, clubBookId, data) => apiRequest(`${club(id)}/books/${Number(clubBookId)}/posts`, send("POST", data));
export const deletePost = (id, postId) => apiRequest(`${club(id)}/posts/${Number(postId)}`, send("DELETE"));
// Replies to a post (one level): the first three come with the post; GET pages the rest, oldest first (`after` is the last id already seen; the answer has next_after).
export const getReplies = (id, postId, after) => apiRequest(`${club(id)}/posts/${Number(postId)}/replies${after ? `?after=${Number(after)}` : ""}`);
export const createReply = (id, postId, body) => apiRequest(`${club(id)}/posts/${Number(postId)}/replies`, send("POST", { body }));
export const reportPost = (id, postId, reason) => apiRequest(`${club(id)}/posts/${Number(postId)}/report`, send("POST", reason ? { reason } : {}));
export const editPost = (id, postId, body) => apiRequest(`${club(id)}/posts/${Number(postId)}`, send("PATCH", { body }));
export const getReports = id => apiRequest(`${club(id)}/reports`);
export const reviewPost = (id, postId, action) => apiRequest(`${club(id)}/posts/${Number(postId)}/review`, send("POST", { action }));

// Meetings and RSVPs (one upcoming meeting per club), and the vote on the next book.
export const createMeeting = (id, data) => apiRequest(`${club(id)}/meetings`, send("POST", data));
export const updateMeeting = (id, meetingId, data) => apiRequest(`${club(id)}/meetings/${Number(meetingId)}`, send("PATCH", data));
export const setRsvp = (id, meetingId, status) => apiRequest(`${club(id)}/meetings/${Number(meetingId)}/rsvp`, send("PUT", { status }));
export const meetingCalendarUrl = (id, meetingId) => `${API_BASE_URL}${club(id)}/meetings/${Number(meetingId)}.ics`;
export const getSuggestions = id => apiRequest(`${club(id)}/suggestions`);
export const suggestBook = (id, bookId) => apiRequest(`${club(id)}/suggestions`, send("POST", { book_id: bookId }));
export const removeSuggestion = (id, suggestionId) => apiRequest(`${club(id)}/suggestions/${Number(suggestionId)}`, send("DELETE"));
export const setVote = (id, suggestionId, voted) => apiRequest(`${club(id)}/suggestions/${Number(suggestionId)}/vote`, send(voted ? "PUT" : "DELETE"));
export const closeVote = id => apiRequest(`${club(id)}/suggestions/close`, send("POST"));

// Club extras (approved 16 Dec): past meetings (paid clubs), and the owner's export.
export const getPastMeetings = id => apiRequest(`${club(id)}/meetings?when=past`);
export const getExportSummary = id => apiRequest(`${club(id)}/export/summary`);
export const getClubExport = id => apiRequest(`${club(id)}/export`, { responseType: "response" });
