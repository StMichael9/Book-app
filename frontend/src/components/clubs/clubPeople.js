import { AVATAR_COLOURS } from "../profile/avatarColours.js";

// A member's cloth colour is chosen by their name, so the same person is the same colour in the stack, on the fore-edge, in posts and in the members list.
export const colourFor = name => { let sum = 0; for (const char of String(name || "")) sum = (sum * 31 + char.charCodeAt(0)) % 9973; return AVATAR_COLOURS[sum % AVATAR_COLOURS.length][0]; };

// Members as the avatar stack draws them: a name and a colour.
export const clubPeople = list => list.map(member => ({ name: member.name || "", colour: colourFor(member.name) }));
