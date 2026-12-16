// The Plans page (/pricing): approved by Michael, 16 Dec 2026 (.impeccable/mocks/pricing-terms; the UI lead's edits in
// .local-dev/specs/ui-pricing-terms-approved-2026-12-16.md win over the drafts). Prices come from the API, never typed in here.
import { money } from "./billingCopy.js";

export const PLANS = "Plans";
export const PLANS_INTRO = "Reading on Bookvane is free. Book clubs that want more can add a club plan. The organizer pays once for the whole club; members never pay.";
export const FOR_CLUBS = "For book clubs";
export const FOR_READERS = "For readers";
export const MONTHLY = "Monthly";
export const YEARLY = "Yearly";
export const FREE_CLUB = "Free club";
export const FREE_READER = "Free reader";
export const FOREVER = "Forever";
export const FREE_CLUB_PERKS = ["Up to 10 members", "One organizer", "Discussion with spoiler tags, book voting, meetings and RSVPs, reading parts and invites",
  "Export your club’s data any time"];
export const PLUS_PAGE_PERKS = ["Up to 100 members", "Co-organizers to help run the club", "Reminders before meetings and reading parts", "A record of every meeting",
  "Free for 30 days, no card needed"];
export const LARGE_PAGE_PERKS = ["Everything in Club Plus", "No member limit"];
export const READER_PERKS = ["Your reading tracker and search", "Phone scan", "Goodreads and StoryGraph import", "Joining any club"];
export const PATRON_PAGE_PERKS = ["For readers who want to support Bookvane", "A Patron badge on your profile", "A vote on what gets built next", "New features first"];
export const START_A_CLUB = "Start a club";
export const TRY_FREE = "Try free for 30 days";
export const BECOME_PATRON = "Become a Patron";
export const FOUNDING_OFFERS = "Founding offers";
export const foundingClubs = cents => `Founding clubs: the first 20 clubs that pay for Club Plus yearly pay ${money(cents)} a year, for as long as they stay subscribed.`;
export const foundingPatrons = cents => `Founding Patrons: the first 50 Patrons pay ${money(cents)} a month, for as long as they stay subscribed.`;
export const OUR_PROMISES = "Our promises";
export const PROMISES = ["No ads on any plan, ever.", "We never sell or rent your reading data.", "Your personal reading tools stay free forever.",
  "Nobody is removed from a club when a plan ends. The club just can’t add members past its new limit.", "Cancel any time in Settings.",
  "Price changes get 30 days’ notice, and founding prices stay locked while you stay subscribed.", "Export your club’s data any time, free.",
  "Book links earn Bookvane a small commission from Bookshop.org, and we say so next to every link."];
export const SMALL_RENEW = "Plans renew until you cancel. No partial refunds: if you cancel, your plan stays active until the end of the period you paid for.";
export const SMALL_US = "Plans are for buyers in the US for now. Payments are handled securely by Stripe. Questions? support@bookvane.me";
export const TERMS_OF_SERVICE = "Terms of Service";
export const PRIVACY_POLICY = "Privacy Policy";
export const CONTENTS = "Contents";
export const lastUpdated = date => `Last updated ${date}`;

export const monthlyUnit = "USD a month, plus tax";
export const yearlyUnit = "USD a year, plus tax";
export const orYearly = (yearCents, saveCents) => `or ${money(yearCents)} a year · save ${money(saveCents)}`;
export const saveOnMonthly = saveCents => `Save ${money(saveCents)} on paying monthly`;
