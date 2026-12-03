# Sign-up onboarding and the For you row (2 Dec 2026)

Branch `ui/v3-onboarding-for-you`. Waits for `codex/v3-for-you` (`GET /me/for-you`, `POST /me/taste`).

- `/welcome` (signed-in only): step 1 genre chips, step 2 a cover grid of `sort=mix` books; taps are sent once with "Show my books". Skip sends nothing more.
- New accounts go to `/welcome` after registering, unless `?returnTo=` or `?save=` is present (those win).
- Home nudge ("Tell us what you like"): shown with no genre preferences until hidden. Hiding is kept per browser and forgotten on sign-out and sign-up, because the client has no account id.
- For you row on Home: genre and author reasons only; `taste` and `popular` show no line (wording not approved). Hidden when `has_preferences` is false or the request fails.
- The preferences save uses the existing `POST /me/preferences`.
