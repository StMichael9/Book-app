// Every string of the clubs redesign, in one place for quick edits. Wording is Michael's approved set with the UI lead's wording review
// (.local-dev/handoffs/clubs-wording-review.md, 24 Nov 2026) applied; the mocks are club-books-tab.html and club-discussion-members.html.

// The club page: This week and the tabs
export const THIS_WEEK = "This week";
export const NOW_READING = "Now reading";
export const readTo = (page, when) => (when ? `Read to ${page} by ${when}` : `Read to ${page}`);
export const youreOn = page => `You’re on p. ${page}.`;
export const pastPage = (count, page) => (count === 1 ? `1 member is past p. ${page}.` : `${count} members are past p. ${page}.`);
export const cardPlace = (page, first) => (first ? `You’re on p. ${page}` : `you’re on p. ${page}`);
export const UP_TO_DATE = "You’re up to date";
export const nextPart = (page, when) => (when ? `Next: ${page} by ${when}.` : `Next: ${page}.`);
export const MAKE_A_READING_PLAN = "Make a reading plan";
export const NO_BOOK_CHOSEN = "No book chosen yet.";
export const UPDATE_MY_PAGE = "Update my page";
export const CLUB_TABS = [["discussion", "Discussion"], ["books", "Books"], ["members", "Members"]];
export const CLUB_TABS_LABEL = "Club sections";
export const MEMBERS = "Members";
export const JUST_YOU = "Just you so far";
export const newPosts = count => `${count} new`;
// Read after the Clubs nav item and after a club's name when something is new there (the dot itself is decorative). Pending Michael's OK.
export const HAS_NEW_LABEL = " · new";

// Set up your club (owners and admins, until the three steps are done)
export const SET_UP_YOUR_CLUB = "Set up your club";
export const STEP_CHOOSE_BOOK = "Choose the first book";
export const CHOOSE_A_BOOK = "Choose a book";
export const STEP_PLAN = "Plan the reading (optional)";
export const STEP_INVITE = "Invite your members";

// Discussion
export const WRITE_A_POST = "Write a post";
export const YOUR_POST = "Your post";
export const POST_PLACEHOLDER = "What did you think?";
export const SPOILERS_UP_TO_PAGE = "Spoilers up to page";
export const SPOILERS_HELP = "Hidden from anyone who hasn’t reached this page.";
export const NO_SPOILERS = "No spoilers";
export const POST = "Post";
export const unlockAt = (count, page) => (count === 1 ? `1 post unlocks at ${page}.` : `${count} posts unlock at ${page}.`);
export const NO_POSTS = "No posts yet.";
export const POST_DELETED = "This post was deleted.";
export const POSTS_OPEN_WHEN_BOOK = "Posts open once the club picks a book.";
export const OLDER_POSTS = "Older posts";
export const upTo = page => `up to ${page}`;
export const NO_SPOILERS_META = "no spoilers";
export const YOU = "You";
export const REACHED_A_PAGE = "Choose a page you’ve reached.";
export const reachedAPageAt = page => `Choose a page you’ve reached. You’re on p. ${page}.`;
export const EDIT_POST = "Edit post";
export const DELETE_POST = "Delete post";
export const REPORT_POST = "Report post";
export const REMOVE_POST = "Remove post";
export const spoilersFixed = page => `Spoilers up to ${page}`;
export const SAVE = "Save";
export const CANCEL = "Cancel";
export const DELETE_POST_TITLE = "Delete your post?";
export const CANT_UNDO = "This can’t be undone.";
export const removePostTitle = name => `Remove ${name}’s post?`;
export const REPORT_THIS_POST = "Report this post?";
export const REPORT_PRIVACY = "Only the club’s owner and co-organizers see reports.";
export const WHY_OPTIONAL = "Why? (optional)";
export const REPORT = "Report";
export const REPORTED = "Reported.";

// Books (the Books tab)
export const UP_NEXT = "Up next";
export const READ_TOGETHER = "Read together";
export const ADD_A_BOOK = "Add a book";
export const fromDate = date => `From ${date}`;
export const NO_DATE_YET = "No date yet";
export const finishedCount = (done, total) => `${done} of ${total} finished`;
export const byDate = (label, date) => (date ? `${label} by ${date}` : label);
export const endDate = date => `end ${date}`;
export const EDIT_READING_PLAN = "Edit reading plan";
export const FINISH_THIS_BOOK = "Finish this book";
export const REMOVE_BOOK = "Remove book";
export const START_READING_NOW = "Start reading now";
export const REMOVE_FROM_HISTORY = "Remove from history";
export const READ_IT_NOW = "Read it now";
export const READ_IT_NEXT = "Read it next";
export const ADD_TO_CLUB = "Add to club";
export const FINISH_BY = "Finish by";
export const SPLIT_INTO = "Split into";
export const parts = count => (count === 1 ? "1 part" : `${count} parts`);
export const PLAN_HELP = "Pages are split evenly. You can change any part.";
export const SAVE_PLAN = "Save plan";
export const SKIP = "Skip";
export const part = number => `Part ${number}`;
export const toPage = (page, date) => `to ${page} by ${date}`;
export const endBy = date => `End by ${date}`;
export const finishTitle = title => `Finish ${title}?`;
export const finishText = next => (next ? `It moves to Read together. ${next} becomes the club’s book.` : "It moves to Read together. No next book yet.");
export const FINISH_CONFIRM = "Finish book";
export const finishFirstTitle = current => `Finish ${current} first?`;
export const finishFirstText = (current, next) => `${current} moves to Read together, and ${next} becomes the club’s book.`;
export const FINISH_AND_START = "Finish and start";
export const removeBookTitle = title => `Remove ${title} from the club?`;
export const REMOVE_BOOK_TEXT = "Its reading plan and posts are deleted too. This can’t be undone.";

// Members
export const INVITE_PEOPLE = "Invite people";
export const placesUsed = (used, cap) => `${used} of ${cap} places used`;
export const NOT_SHARING = "not sharing";
export const SHARE_MY_PROGRESS = "Share my progress";
export const SHARE_HELP = "Members see the page you’re on.";
export const SHARING_ON = "Sharing on";
export const SHARING_OFF = "Sharing off";
export const seeAll = count => `See all ${count}`;
export const MAKE_ADMIN = "Make co-organizer";
export const MAKE_MEMBER = "Make member";
export const REMOVE_FROM_CLUB = "Remove from club";
export const LEAVE_CLUB = "Leave club";
export const ROLE_MEMBER = "Member";
export const ROLE_ADMIN = "Co-organizer";
export const ROLE_ADMIN_PAUSED = "Co-organizer (paused)";
export const roleLabel = member => (member.role === "owner" ? ROLE_OWNER : member.role === "admin" ? (member.role_paused ? ROLE_ADMIN_PAUSED : ROLE_ADMIN) : "");
export const ROLE_OWNER = "Owner";
export const joined = date => `Joined ${date}`;
export const removeMemberTitle = name => `Remove ${name} from the club?`;
export const REMOVE_MEMBER_TEXT = "They’ll need a new invite to rejoin.";
export const REMOVE = "Remove";
export const leaveTitle = name => `Leave ${name}?`;
export const LEAVE_TEXT = "You’ll need a new invite to rejoin.";
// A full club (owner). The upgrade line comes with the plan screens (pricing build, step 4).
export const CLUB_FULL = "Your club is full.";

// Club size (owners): the sizes come from the server (size_choices, per plan; null is "No limit", Club Large only)
export const CHANGE = "Change";
export const CLUB_SIZE = "Club size";
export const SIZE_HELP = "Members can join until the club is full.";
export const ADD_PLACES = "Add places";
export const NO_LIMIT = "No limit";
export const sizeLabel = size => (size == null ? NO_LIMIT : String(size));

// Invite people
export const SHARE_INVITE_LINK = "Share invite link";
export const LINK_COPIED = "Link copied";
export const STOP_THIS_LINK = "Stop this link";
export const inviteLine = (date, left) => (left == null ? `The link works until ${date}.` : `The link works until ${date}. ${left} ${left === 1 ? "place" : "places"} left.`);

// The owner and admin menu
export const EDIT_CLUB = "Edit club";
export const READING_PLAN = "Reading plan";
export const reportedPosts = count => `Reported posts (${count})`;
export const DELETE_CLUB = "Delete club";
export const deleteClubTitle = name => `Delete ${name}?`;
export const DELETE_CLUB_TEXT = "The discussion and reading plan are deleted for everyone. This can’t be undone.";

// Reported posts
export const REPORTED_POSTS = "Reported posts";
export const reportedTimes = count => (count === 1 ? "reported 1 time" : `reported ${count} times`);
export const KEEP_IT = "Keep it";
export const REMOVE_IT = "Remove it";
export const REPORTED_HELP = "A post reported 3 times is hidden until you decide.";
export const NOTHING_TO_REVIEW = "Nothing to review.";

// Start a club
export const START_HELP = "Add a description and colour later in Edit club.";

// Meetings and voting on the next book (Michael approved, 26 Nov 2026)
export const NEXT_MEETING = "Next meeting";
export const VIDEO_CALL = "Video call";
export const JOIN_CALL = "Join call";
export const RSVP_CHOICES = [["going", "Going"], ["maybe", "Maybe"], ["no", "Can’t make it"]];
export const RSVP_LABEL = "Your answer";
export const rsvpWord = status => RSVP_CHOICES.find(([key]) => key === status)?.[1] || "";
export const rsvpCounts = counts => [counts?.going > 0 && `${counts.going} going`, counts?.maybe > 0 && `${counts.maybe} maybe`].filter(Boolean).join(" · ");
export const ADD_TO_CALENDAR = "Add to calendar";
export const readToByMeeting = page => `Read to ${page} by the meeting`;
export const FOR_THE_MEETING = "For the meeting";
export const CHOOSE_NEXT_BOOK = "Choose the next book";
export const SUGGEST_A_BOOK = "Suggest a book";
export const VOTE = "Vote";
export const VOTED = "Voted";
export const votesOf = count => (count === 1 ? "1 vote" : `${count} votes`);
export const CLOSE_THE_VOTE = "Close the vote";
export const chosenLine = (title, count) => `Up next: ${title}. Chosen with ${votesOf(count)}.`;
export const PLAN_THE_MEETING = "Plan the meeting";
export const EDIT_MEETING = "Edit meeting";
export const DATE = "Date";
export const TIME = "Time";
export const WHERE = "Where";
export const QUESTIONS_OPTIONAL = "Questions (optional)";
export const SAVE_MEETING = "Save meeting";

// Join by code or QR, "From your shelves", and handing the club over (Michael approved, 26 Nov 2026)
export const JOIN_A_CLUB = "Join a club";
export const INVITE_CODE = "Invite code";
export const JOIN = "Join";
export const SCAN_A_QR_CODE = "Scan a QR code";
export const POINT_AT_QR = "Point your camera at the club’s QR code";
export const OR_TYPE_CODE = "or type the invite code";
export const JOIN_HELP = "Or open the invite link you were sent.";
export const WRONG_CODE = "That code doesn’t match a club. Check it with the person who invited you.";
export const FROM_YOUR_SHELVES = "From your shelves";
export const WANT_TO_READ = "Want to read";
export const OWNED = "Owned";
export const ADD = "Add";
// The club menu (owners and admins): books the club read before it came to Bookvane. Michael approved, 5 Dec 2026.
export const ADD_PAST_BOOKS = "Add past books";
export const CHOOSE_WHO_RUNS = "Choose who runs the club after you.";
export const LEAVE_AND_HAND_OVER = "Leave and hand over";
export const MAKE_OWNER = "Make owner";
export const makeOwnerTitle = name => `Make ${name} the owner?`;
export const MAKE_OWNER_TEXT = "You’ll stay in the club as a co-organizer.";

// The club redesign (approved by Michael, 8 Dec 2026): replies, the pinned announcement, part headings, and the line under the fore-edge.
export const REPLY = "Reply";
export const replyTo = name => `Reply to ${name}`;
export const repliesOf = count => (count === 1 ? "1 reply" : `${count} replies`);
export const pinnedBy = (name, role) => (role === "owner" || role === "admin" ? `Pinned by ${name} · ${role === "admin" ? "co-organizer" : role}` : `Pinned by ${name}`);
export const partRange = (number, from, to) => `Part ${number} · p. ${from}–${to}`;
export const pastIt = count => (count === 1 ? "1 member is past it" : `${count} members are past it`);
export const whereClub = title => `Where the club is in ${title}`;
export const placeAria = (name, place) => `${name}, ${place}`;
// The sheet that updates your page, and the members sheet (the brief of 8 Dec 2026).
export const PAGE_OR_PERCENT = "Page or %";
export const SAVE_PAGE = "Save page";
export const pagesOf = (title, count) => (count ? `${title} · ${count} pages` : title);
export const BACK = "Back";
export const removeBookLabel = title => `Remove ${title}`;
// Scanning an invite code: the camera messages book scanning already uses, without its "type the ISBN" half (the code field is right above).
export const CAMERA_BLOCKED = "Your browser has blocked the camera. Allow it in your browser’s settings for bookvane.me.";
export const CAMERA_OFF = "Camera’s off.";
// Join and club labels used in more than one place.
export const YOUR_CLUBS = "Your clubs";
export const START_A_CLUB = "Start a club";

// When the vote for the next book ends (approved in the club mock, 8 Dec 2026). `date` is the short date, as in the meeting line.
export const voteCloses = date => `Vote closes ${date}`;
// After saving the last page: the step the progress box already has.
export const FINISHED_THE_BOOK = "Finished the book?";
export const YES_FINISHED = "Yes, finished";
export const NOT_YET = "Not yet";
