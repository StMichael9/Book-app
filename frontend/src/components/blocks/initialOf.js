// The one place initials come from: the display name first, then the handle.
export const initialOf = person => ((person?.display_name || person?.handle || "").trim()[0] || "").toUpperCase();
