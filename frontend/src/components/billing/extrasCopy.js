// Club export, past meetings and Patron ideas: approved by Michael, 16 Dec 2026 (.impeccable/mocks/club-extras, the word list;
// .local-dev/specs/ui-club-extras-approved-2026-12-16.md).

export const EXPORT_CLUB_DATA = "Export club data";
export const EXPORT_INTRO = "A zip of spreadsheet files (CSV), one for each:";
export const EXPORT_FILES = [["members", "Members", n => `${n} members`], ["books", "Books", n => `${n} books`],
  ["meetings", "Meetings and RSVPs", n => `${n} meetings`], ["posts", "Posts", n => `${n} posts`]];
export const NAMES_ONLY = "Names only, never email addresses.";
export const DOWNLOAD = "Download";
export const downloaded = name => `Downloaded ${name}.`;

export const PAST_MEETINGS = "Past meetings";
export const meetingsCount = n => `${n} meetings`;
export const PLUS_KEEPS_RECORD = "Club Plus keeps a record of every meeting.";

export const PATRON_IDEAS = "Patron ideas";
export const PATRON_IDEAS_DETAIL = "Vote on what gets built next";
export const WHAT_NEXT = "What gets built next";
export const VOTE_HELP = "Vote for as many as you like. Tap again to take a vote back.";
export const VOTE = "Vote";
export const VOTED = "Voted";
export const votes = n => `${n} votes`;
export const FOR_PATRONS = "This page is for Patrons.";
