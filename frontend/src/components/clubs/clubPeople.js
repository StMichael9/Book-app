import { AVATAR_COLOURS } from "../profile/avatarColours.js";

// Members as the avatar stack draws them: a name and a stable cloth colour by position.
export const clubPeople = list => list.map((member, index) => ({ name: member.name || "", colour: AVATAR_COLOURS[index % AVATAR_COLOURS.length][0] }));
export const colourAt = index => AVATAR_COLOURS[index % AVATAR_COLOURS.length][0];
