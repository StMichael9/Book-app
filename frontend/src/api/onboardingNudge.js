// The Home nudge's "hide" choice. The client doesn't know an account id, so the choice is kept for this browser's signed-in account
// and forgotten on sign-out and on sign-up, which makes it per account in practice. With storage blocked it can't be kept.
const KEY = "bv-onboarding-nudge-hidden";
export const nudgeHidden = () => { try { return localStorage.getItem(KEY) !== null; } catch { return false; } };
export const hideNudge = () => { try { localStorage.setItem(KEY, "1"); } catch { /* hidden for this visit only */ } };
export const forgetNudge = () => { try { localStorage.removeItem(KEY); } catch { /* nothing was kept */ } };
