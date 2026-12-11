import { Plus, UserPlus } from "lucide-react";
import { Cover, ListRow, ListRows, RowIcon, Sheet } from "../blocks/index.js";
import { members as memberCount } from "./clubFormat.js";
import { JOIN_A_CLUB, START_A_CLUB, YOUR_CLUBS } from "./clubCopy.js";

// "Your clubs" for a reader with one club: this club (closes the sheet), then Start a club and Join a club. The club's ⋯ keeps only this club's own items.
export default function ClubSwitcher({ club, book, onClose, onStart, onJoin }) {
  const lead = book ? <Cover book={{ title: book.title, cover_image_url: book.cover_image_url, authors: [] }} size="xs" /> : undefined;
  return <Sheet open onClose={onClose} title={YOUR_CLUBS} focusTitle>
    <ListRows>
      <ListRow lead={lead} title={club.name} detail={memberCount(club.member_count)} onClick={onClose} />
      <ListRow lead={<RowIcon icon={Plus} />} title={START_A_CLUB} onClick={onStart} />
      <ListRow lead={<RowIcon icon={UserPlus} />} title={JOIN_A_CLUB} onClick={onJoin} />
    </ListRows>
  </Sheet>;
}
