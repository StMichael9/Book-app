// Billing wording, approved by Michael on 15 Dec 2026 (.impeccable/mocks/billing, the word table; build note
// .local-dev/specs/ui-billing-screens-approved-2026-12-15.md). Prices never appear here: they come from the API.

export const BILLING = "Billing";
export const plansCount = n => (n === 0 ? "No plans" : n === 1 ? "1 plan" : `${n} plans`);
export const BECOME_PATRON = "Become a Patron";
export const SUPPORT_BOOKVANE = "Support Bookvane";
export const PLAN_NAMES = { patron: "Patron", club_plus: "Club Plus", club_large: "Club Large" };
export const NO_PLANS = "You don’t pay for any plans.";
export const CANCEL_PLAN = "Cancel plan";
export const RENEW_PLAN = "Renew plan";
export const MANAGE_BILLING = "Manage billing";
export const MANAGE_HELP = "Update your card and see receipts.";
export const FOUNDING_PRICE = "Founding price";
export const PAYMENT_FAILED = "Payment failed";

export const NO_REFUNDS = "No partial refunds. If you cancel, your plan stays active until the end of the period you paid for.";
export const SECURE = "Payments are handled securely by Stripe.";
export const QUESTIONS = "Questions? support@bookvane.me";

export const US_TITLE = "Are you in the US?";
export const US_TEXT = "Bookvane plans are for buyers in the US for now.";
export const YES_CONTINUE = "Yes, continue";
export const NO = "No";
export const NOT_IN_US = "Plans aren’t available outside the US.";

export const CLUB_PLAN = "Club plan";
export const onFree = name => `${name} is on Free · up to 10 members`;
export const PLUS_PERKS = ["Up to 100 members", "Co-organizers to help run the club", "Reminders before meetings and reading parts",
  "A record of every meeting"];          // Michael, 16 Dec: past books stay free; Club Plus keeps the meeting record
export const LARGE_PERKS = ["Everything in Club Plus", "No member limit"];
export const TRY_FREE = "Try free for 30 days";
export const MONTHLY = "Monthly";
export const yearlySave = cents => `Yearly · save ${money(cents)}`;
export const TRIAL_ROW = "Club Plus · free trial";
export const noCardBack = date => `Without a card, the club goes back to Free on ${date}. Nobody is removed.`;
export const ADD_A_CARD = "Add a card";
export const SWITCH_TO_LARGE = "Switch to Club Large";
export const SWITCH_TO_PLUS = "Switch to Club Plus";            // a club that has used its trial (Michael, 16 Dec)
export const TO_CANCEL = "To cancel, go to Settings, Billing.";
export const CLOSE = "Close";
export const CANCEL = "Cancel";

export const PATRON_PERKS = ["A Patron badge on your profile", "A vote on what gets built next", "New features first"];
export const foundingPatron = (price, left) => `Founding Patron: ${price} a month for as long as you stay.${left != null ? ` ${left} of 50 places left.` : ""}`;

export const TRY_PLUS_FREE = "Try Club Plus free";
export const PLUS_ALLOWS_100 = "Club Plus allows up to 100 members.";
export const MOST_PLUS_ALLOWS = "That’s the most Club Plus allows. Club Large has no limit.";
export const SEE_LARGE = "See Club Large";
export const PAUSED_LINE = "Co-organizers are paused on the free plan.";
export const UPGRADE_TO_RESUME = "Upgrade to turn back on";
export const NEED_MORE = "Need more than 10? Club Plus allows up to 100.";

export const SOMETHING_WRONG = "That didn’t work. Please try again.";

// $8, $4.99, $15
export function money(cents) {
  if (cents == null) return "";
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

export const priceLine = interval => `USD a ${interval}, plus tax`;

// 14 Jan (the year when it isn't this year)
export function shortDate(iso) {
  if (!iso) return "";
  const date = new Date(iso), now = new Date();
  const opts = { day: "numeric", month: "short", timeZone: "UTC", ...(date.getUTCFullYear() !== now.getUTCFullYear() ? { year: "numeric" } : {}) };
  return date.toLocaleDateString("en-GB", opts);
}

// The detail line under a plan on the Billing page.
export function planDetail(item) {
  const price = `${money(item.price_cents)} a ${item.interval || "month"}`;
  if (item.in_grace) return { failed: true, text: `update your card by ${shortDate(item.grace_ends)}` };    // shown after a red "Payment failed"
  if (item.status === "trialing") return { text: `Free trial · ends ${shortDate(item.current_period_end)}` };
  if (item.cancel_at_period_end) return { text: `Cancels on ${shortDate(item.current_period_end)} · ${price}` };
  return { text: [`Renews ${shortDate(item.current_period_end)}`, price, item.founding ? FOUNDING_PRICE : ""].filter(Boolean).join(" · ") };
}

export const planTitle = item => (item.kind === "patron" ? PLAN_NAMES.patron : `${PLAN_NAMES[item.kind]} · ${item.club_name || "your club"}`);
