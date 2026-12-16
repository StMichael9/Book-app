import { LIVE } from "../ui-v2/landing/landingCopy.js";

// Whether the Plans page, the Terms and the Privacy page's plan sections show: for everyone once LIVE.clubPlus is switched on at go-live,
// before that only for readers who can buy (admins).
export const plansLive = profile => LIVE.clubPlus || Boolean(profile?.can_buy);
