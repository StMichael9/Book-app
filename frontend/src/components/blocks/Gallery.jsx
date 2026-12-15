import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Bookmark, Moon, Sun } from "lucide-react";
import { BookCard, Avatar, AvatarRing, AvatarStack, Bookcase, BookcaseSkeleton, BubbleRow, ListBubble, NewBubble, Button, Chip, ChipChoiceGroup, ChipRow, ClubEdge, Cover, Empty, ListRow, ListRows, Loading, Menu, MenuPanel, RowIcon, Sheet, SheetPanel, Tabs, TextField, focusFirstError } from "./index.js";
import { BOOKS, CLUB, PEOPLE, SPACING } from "./galleryData.js";

// Admin-only gallery: every block in its kinds, sizes and states, light and dark side by side. Admin-facing labels only.
const MENU_ITEMS = [{ id: "pin", label: "Pin to Up next" }, { id: "lend", label: "Lend this book" }, { id: "list", label: "Add to a list" }, { id: "remove", label: "Remove from My Books", danger: true }];
const Note = ({ children }) => <p className="bvb-gallery-note">{children}</p>;
const Label = ({ children }) => <p className="bvb-gallery-label">{children}</p>;

function Section({ id, title, note, children }) {
  return <section className="bvb-gallery-section" id={id} aria-labelledby={`${id}-title`}><h2 id={`${id}-title`}>{title}</h2>{note && <Note>{note}</Note>}{children}</section>;
}

// The same content in a light frame and a dark frame.
function Pair({ children }) {
  return <div className="bvb-gallery-pair">{["light", "dark"].map(theme => <div key={theme} className="bv-root bvb-frame" data-theme={theme} data-frame={theme}>{children}</div>)}</div>;
}

function Tokens() {
  const [played, setPlayed] = useState({ kind: "", n: 0 });
  const play = kind => setPlayed(value => ({ kind, n: value.n + 1 }));
  const [pressed, setPressed] = useState(false);
  const press = () => { setPressed(true); setTimeout(() => setPressed(false), 300); };
  const cls = { reveal: "bvb-reveal", rise: "bvb-reveal bvb-reveal--rise", move: "bvb-move", tap: "bvb-tap" }[played.kind] || "";
  return <Section id="tokens" title="Tokens" note="Spacing steps, three radii and the two motion timings. Page and sheet rhythm are named tokens (gap-section, gap-head, gap-item, page-x).">
    <Label>Spacing (px)</Label>
    <div className="bvb-swatches">{SPACING.map(value => <span key={value} className="bvb-swatch"><i style={{ "--bvb-swatch": `var(--bv-space-${value / 4 > 5 ? ({ 24: 6, 32: 8, 40: 10, 48: 12, 64: 16 })[value] : value / 4})` }} />{value}</span>)}</div>
    <Label>Radius</Label>
    <div className="bvb-swatches">{[["cover", "var(--bv-r-cover)", "4"], ["surface", "var(--bv-r-surface)", "16"], ["pill", "var(--bv-r-pill)", "999"]].map(([name, radius, px]) => <span key={name} className="bvb-swatch bvb-swatch--radius"><i style={{ "--bvb-swatch": radius }} />{name} {px}</span>)}</div>
    <Label>Motion: quick 150ms, move 300ms, one curve</Label>
    <div className="bvb-stack">
      <Button kind="secondary" size="compact" onClick={() => { play("tap"); press(); }}>Play tap</Button>
      <Button kind="secondary" size="compact" onClick={() => play("reveal")}>Play reveal</Button>
      <Button kind="secondary" size="compact" onClick={() => play("rise")}>Play menu reveal</Button>
      <Button kind="secondary" size="compact" onClick={() => play("move")}>Play move</Button>
      <div key={played.n} className={`bvb-demo ${cls}`} style={pressed ? { transform: "scale(.97)" } : undefined} aria-hidden="true" data-motion={played.kind} />
    </div>
  </Section>;
}

function Covers() {
  const [saved, setSaved] = useState(false);
  return <Section id="cover" title="1 · Book cover" note="Four sizes. The cloth jacket paints first and artwork reveals over it. The save mark is an Icon button at the bottom right.">
    <Pair>
      <Label>xs · s · m · l, with artwork</Label>
      <div className="bvb-stack bvb-stack--end">{["xs", "s", "m", "l"].map(size => <Cover key={size} book={BOOKS.hellbent} size={size} />)}</div>
      <Label>Cloth jacket (no artwork)</Label>
      <div className="bvb-stack bvb-stack--end">{["xs", "s", "m", "l"].map(size => <Cover key={size} book={BOOKS.piranesi} size={size} />)}</div>
      <Label>Save mark: rest and saved</Label>
      <div className="bvb-stack bvb-stack--end"><Cover book={BOOKS.wing} size="m" mark={{ pressed: saved, onToggle: () => setSaved(value => !value) }} /><Cover book={BOOKS.ego} size="m" mark={{ pressed: true, onToggle: () => {} }} /></div>
    </Pair>
  </Section>;
}

function Cards() {
  return <Section id="card" title="2 · Book card" note="Tile: cover, title (2 lines), author, optional meta and at most one action. Wide: for Reading now, with the fore-edge. With an action, only the title opens the book.">
    <Pair>
      <Label>Tile: no action (cover and title open the book) · with one action · compact</Label>
      <div className="bvb-stack bvb-stack--start">
        <BookCard book={BOOKS.piranesi} to="/browse" />
        <BookCard book={BOOKS.wing} to="/browse" meta="Fantasy · 2023" action={<Button kind="secondary" size="compact">Start reading</Button>} />
        <BookCard book={BOOKS.ego} to="/browse" compact />
      </div>
      <Label>Wide, for Reading now</Label>
      <BookCard book={BOOKS.hellbent} kind="wide" to="/browse" progress={{ value: 86, label: "Page 350 of 406" }} meta="Page 350 of 406" action={<Button kind="secondary" size="compact">Update progress</Button>} />
      <Label>Wide, cloth jacket, just started</Label>
      <BookCard book={BOOKS.ego} kind="wide" to="/browse" progress={{ value: 8, label: "Page 18 of 224" }} meta="Page 18 of 224" action={<Button kind="secondary" size="compact">Update progress</Button>} />
    </Pair>
  </Section>;
}

// Variants added with the club page (8 Dec 2026): the shared fore-edge, a pick-one list row, and a dropdown field.
const EDGE_PEOPLE = [{ key: 1, name: "Kamara", colour: "rust", share: .62, place: "p. 140" }, { key: 2, name: "Amara", colour: "sage", share: .39, place: "p. 88" }, { key: 3, name: "Jo", colour: "plum", share: .42, place: "p. 95" }, { key: 4, name: "Dee", colour: "mustard", share: .13, place: "p. 30" }];
const BINS = Array.from({ length: 48 }, (_, index) => Math.round(2 + 14 * Math.exp(-(((index - 21) / 9) ** 2)) + (index % 5)));
const edgeName = (person, you) => `${you ? "You" : person.name}, ${person.place}`;
function ClubEdges() {
  const me = { name: "Sam", colour: "ink", share: .41, place: "p. 92" };
  return <Section id="club-edge" title="2b · Shared fore-edge (club)" note="A form of the fore-edge for a club's book: your read part in green, the club's target as the rust mark, and who is where above it. Up to 12 members who share show as avatars (people within 10 pages stack); more than 12 become a density strip with only you marked.">
    <Pair>
      <Label>12 or fewer sharing: avatars, you on top with a green ring</Label>
      <ClubEdge label="Where the club is in Piranesi" title="Reading progress for Piranesi" value={41} readTo={47} pageCount={224} mine={me} people={EDGE_PEOPLE} nameOf={edgeName} />
      <Label>More than 12: a density strip, only you marked</Label>
      <ClubEdge label="Where the club is in Piranesi" title="Reading progress for Piranesi" value={41} readTo={47} pageCount={224} mine={me} bins={BINS} nameOf={edgeName} />
    </Pair>
  </Section>;
}

function PickRows() {
  const [pick, setPick] = useState("amara");
  return <Section id="row-pick" title="3b · Pick-one rows" note="A list row that chooses one: the chosen row carries a tick and aria-pressed. For lists too long for chips (who runs the club).">
    <Pair><ListRows>{[["amara", "Amara", "Admin", "plum"], ["kamara", "Kamara", undefined, "rust"], ["jo", "Jo", undefined, "sage"]].map(([id, name, detail, colour]) => <ListRow key={id} lead={<Avatar name={name} colour={colour} size="m" />} title={name} detail={detail} selected={pick === id} onClick={() => setPick(id)} />)}</ListRows></Pair>
  </Section>;
}

function SelectField() {
  return <Section id="field-select" title="7b · Dropdown field" note="TextField with select: the same label, pill and helper line, for one-of lists that are too long for chips. With `prefix`, fixed muted text sits inside the field before what the reader types.">
    <Pair><TextField select label="Split into" helper="Pages are split evenly. You can change any part." defaultValue="4">{[1, 2, 3, 4, 5, 6].map(count => <option key={count} value={count}>{count === 1 ? "1 part" : `${count} parts`}</option>)}</TextField></Pair>
    <Pair><TextField label="Your link" prefix="bookvane.me/u/" helper="3–30 lowercase letters, numbers or hyphens." defaultValue="ada-reads" /></Pair>
  </Section>;
}

function Rows() {
  return <Section id="row" title="3 · List row" note="One row, one tap. Leading: cover, avatar or icon. Trailing: a chevron, one compact button or a quiet value. A hairline divides rows; no card behind them.">
    <Pair><ListRows>
      <ListRow lead={<Cover book={BOOKS.ego} size="xs" />} title="Ego is the Enemy" detail="Lent to Kamara · due back 2 Dec" action={<Button kind="text" size="compact">Remind</Button>} />
      <ListRow lead={<Avatar name="Amara" colour="plum" />} title="Amara" detail="Owner · on page 112" to="/browse" chevron />
      <ListRow lead={<RowIcon icon={Sun} />} title="Appearance" detail="Light, dark or match device" onClick={() => {}} value="Device" />
      <ListRow title="A row with no leading element and a detail that is long enough to need a second line on a phone, then stops there" to="/browse" chevron />
    </ListRows></Pair>
  </Section>;
}

function Buttons() {
  const forced = ["is-hover", "is-pressed", "is-focus"];
  return <Section id="button" title="4 · Button" note="Four kinds, two sizes, one tone. Primary: one per screen. Danger is text or secondary; filled only on a sheet's final confirm.">
    <Pair>
      <Label>Primary · secondary · text · icon</Label>
      <div className="bvb-stack"><Button kind="primary">Start reading</Button><Button kind="secondary">Update progress</Button><Button kind="text">See all</Button><Button kind="icon" aria-label="Save Hellbent"><Bookmark aria-hidden="true" /></Button><Button kind="icon" clear aria-label="Close"><Moon aria-hidden="true" /></Button></div>
      <Label>Compact (40, with a 44 hit area)</Label>
      <div className="bvb-stack"><Button kind="primary" size="compact">Lend</Button><Button kind="secondary" size="compact">Remind</Button><Button kind="text" size="compact">Undo</Button></div>
      <Label>Danger tone: text, secondary, and the final confirm</Label>
      <div className="bvb-stack"><Button kind="text" tone="danger">Remove</Button><Button kind="secondary" tone="danger">Remove from My Books</Button><Button kind="primary" tone="danger" confirm>Delete list</Button></div>
      <Label>Disabled and busy</Label>
      <div className="bvb-stack"><Button kind="primary" disabled>Start reading</Button><Button kind="secondary" disabled>Update progress</Button><Button kind="secondary" busy>Saving…</Button></div>
      <Label>Hover · pressed · focus (forced for the gallery; live on every control)</Label>
      <div className="bvb-stack">{forced.map(state => <Button key={state} kind="primary" className={state}>{state.slice(3)}</Button>)}{forced.map(state => <Button key={`s${state}`} kind="secondary" className={state}>{state.slice(3)}</Button>)}</div>
    </Pair>
    <Label>On the cloth band (tokens swap, the kind does not)</Label>
    <div className="bv-root bvb-frame bvb-band" data-theme="light"><div className="bvb-stack"><Button kind="primary" onBand>Continue reading</Button><Button kind="secondary" onBand>Add a book</Button><Button kind="text" onBand>See all</Button><Button kind="icon" onBand aria-label="Options for the band"><Bookmark aria-hidden="true" /></Button></div></div>
  </Section>;
}

function Chips() {
  const [picked, setPicked] = useState(["Fantasy"]);
  const [length, setLength] = useState("short");
  const toggle = name => setPicked(list => list.includes(name) ? list.filter(item => item !== name) : [...list, name]);
  return <Section id="chip" title="5 · Chip" note="Filter chips are buttons with aria-pressed; a one-of choice is a radio group. The row scrolls sideways on phones with edge fades.">
    <Pair>
      <Label>Filter chips with counts</Label>
      <ChipRow label="Genres">{[["Fantasy", 977], ["Romance", 663], ["Thriller"], ["Mystery & crime"], ["Something short"]].map(([name, count]) => <Chip key={name} selected={picked.includes(name)} count={count} onClick={() => toggle(name)}>{name}</Chip>)}</ChipRow>
      <Label>One-of choice</Label>
      <ChipChoiceGroup label="Length" name="length" value={length} onChange={setLength} options={[{ value: "short", label: "Short" }, { value: "medium", label: "Medium" }, { value: "long", label: "Long", disabled: true }]} />
      <Label>Disabled</Label>
      <ChipRow label="Disabled chips"><Chip disabled>Poetry</Chip></ChipRow>
    </Pair>
  </Section>;
}

function TabsBlock() {
  const tabs = [{ id: "discussion", label: "Discussion", count: 3 }, { id: "books", label: "Books" }, { id: "members", label: "Members", count: 7 }];
  const copy = { discussion: "3 new posts since your last visit.", books: "Now reading: Piranesi. 4 past books.", members: "7 members, 5 reading this month." };
  return <Section id="tabs" title="6 · Tabs" note="A real tablist. Arrow keys, Home and End move between tabs and the selection follows focus.">
    <Pair>
      <Label>On paper</Label>
      <Tabs label={`${CLUB} sections`} tabs={tabs}>{id => <p>{copy[id]}</p>}</Tabs>
    </Pair>
    <Label>On the cloth band (tokens swap)</Label>
    <div className="bv-root bvb-frame bvb-band" data-theme="light"><Tabs label="My Books shelves" tone="band" tabs={[{ id: "all", label: "All", count: 42 }, { id: "reading", label: "Reading", count: 3 }, { id: "want", label: "Want to read", count: 17 }]} /></div>
  </Section>;
}

function Fields() {
  const form = useRef(null);
  const [errors, setErrors] = useState({});
  const submit = event => {
    event.preventDefault();
    const data = new FormData(form.current), next = {};
    if (!data.get("who").trim()) next.who = "Add a name.";
    if (!data.get("due").trim()) next.due = "Pick a date after today.";
    flushSync(() => setErrors(next));
    focusFirstError(form.current);
  };
  return <Section id="field" title="7 · Text field" note="Label above, one helper line below with an optional counter. An error replaces the helper, names the fix, and focus moves to the first error.">
    <Pair>
      <TextField label="Who are you lending it to?" helper="Only you see this name." defaultValue="Sam" />
      <Label>Error</Label>
      <TextField label="Due back" error="Pick a date after today." defaultValue="1 Dec 2026" />
      <Label>Textarea with counter</Label>
      <TextField label="About you" multiline helper="Optional" counter={{ value: 42, max: 160 }} defaultValue="Thrillers on the train, classics at night." />
      <Label>Search and disabled</Label>
      <TextField label="Search your books" type="search" placeholder="Title or author" />
      <TextField label="Handle" disabled defaultValue="sam" className="bvb-gap" />
    </Pair>
    <Label>Submit empty to see focus move to the first error</Label>
    <form ref={form} noValidate onSubmit={submit} className="bv-root bvb-frame" data-theme="light" aria-label="Lend form">
      <div className="bvb-stack bvb-stack--col"><TextField label="Who are you lending it to?" name="who" error={errors.who} /><TextField label="Due back" name="due" error={errors.due} /><div><Button kind="primary" type="submit">Lend</Button></div></div>
    </form>
  </Section>;
}

function Menus() {
  const [last, setLast] = useState("");
  const items = MENU_ITEMS.map(item => ({ ...item, onSelect: () => setLast(item.label) }));
  return <Section id="menu" title="8 · Menu" note="The ⋯ trigger opens a popover on desktop and a sheet of rows on phones. A destructive item goes last, after a divider. Esc and an outside tap close it and focus returns to the trigger.">
    <div className="bvb-stack"><h3 className="bvb-gallery-h3">Hellbent</h3><Menu label="Options for Hellbent" items={items} /><span data-testid="menu-last">{last}</span></div>
    <Pair><MenuPanel items={MENU_ITEMS} /></Pair>
  </Section>;
}

function Sheets() {
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);
  return <Section id="sheet" title="9 · Sheet" note="One style, one pinned action bar: the primary full width, Cancel beside it on desktop and below it on phones. A confirm names its action.">
    <div className="bvb-stack"><Button kind="primary" onClick={() => setOpen("lend")}>Open form sheet</Button><Button kind="secondary" onClick={() => setOpen("list")}>Open list sheet</Button><Button kind="secondary" tone="danger" onClick={() => setOpen("confirm")}>Open confirm sheet</Button></div>
    <Sheet open={open === "lend"} onClose={close} title="Lend this book" primary={{ label: "Lend", props: { onClick: close } }}><TextField label="Who are you lending it to?" /></Sheet>
    <Sheet open={open === "list"} onClose={close} title="Add to a list" width="list" primary={{ label: "Done", props: { onClick: close } }}><ListRows><ListRow lead={<Cover book={BOOKS.piranesi} size="xs" />} title="Piranesi" detail="Fantasy" onClick={close} /><ListRow lead={<Cover book={BOOKS.wing} size="xs" />} title="Fourth Wing" detail="Fantasy" onClick={close} /></ListRows></Sheet>
    <Sheet open={open === "confirm"} onClose={close} title="Delete this list?" primary={{ label: "Delete list", danger: true, props: { onClick: close } }}><p>Your books stay in My Books.</p></Sheet>
    <Pair><SheetPanel title="Lend this book" primary={{ label: "Lend" }} phone><TextField label="Who are you lending it to?" /></SheetPanel></Pair>
  </Section>;
}

function Avatars() {
  return <Section id="avatar" title="10 · Avatar and stack" note="Round cloth discs at 24, 32, 40 and 72. The stack shows up to four, overlapping by a quarter with a paper ring, then +n.">
    <Pair>
      <div className="bvb-stack">{["s", "m", "l", "xl"].map(size => <Avatar key={size} name="Sam" colour="ink" size={size} />)}<Avatar size="l" icon={Moon} colour="plum" /></div>
      <Label>{CLUB}</Label>
      <div className="bvb-stack"><AvatarStack people={PEOPLE} total={7} /><AvatarStack people={PEOPLE.slice(0, 2)} /></div>
    </Pair>
  </Section>;
}

function Empties() {
  return <Section id="empty" title="11 · Empty state" note="A 24px line icon in a soft medallion, a title, one plain line and at most one action. Centred when it is the whole page; the error variant offers Try again.">
    <Pair>
      <Empty icon={Bookmark} title="Nothing on your Want to read shelf." action={<Button kind="secondary" size="compact">Discover books</Button>}>Save books you’d like to read next, and they’ll wait for you here.</Empty>
      <Label>Error</Label>
      <Empty error title="The books couldn’t load." onRetry={() => {}}>Nothing has been saved.</Empty>
      <Label>Whole page</Label>
      <Empty page title="Your reading life is waiting." action={<Button kind="secondary" size="compact">Discover books</Button>}>It fills in as you finish books.</Empty>
    </Pair>
  </Section>;
}

function Switches() {
  const [tips, setTips] = useState(true), [digest, setDigest] = useState(false), [failed, setFailed] = useState("");
  return <Section id="switch" title="13 · Switch" note="Only in a list row's trailing slot. It changes the setting at once, with an error line on failure. 52 by 32, a 24px knob, a 44px hit area.">
    <Pair><ListRows>
      <ListRow title="Reading tips by email" detail="A few short emails in your first weeks. Turn off any time." toggle={{ checked: tips, onChange: setTips }} />
      <ListRow title="Club digest" toggle={{ checked: digest, onChange: setDigest }} />
      <ListRow title="Tips are paused" toggle={{ checked: true, busy: true, onChange: () => {} }} />
      <ListRow title="Weekly summary" error={failed} toggle={{ checked: false, onChange: () => setFailed("We couldn’t save that. Try again.") }} />
    </ListRows></Pair>
  </Section>;
}

function Loadings() {
  return <Section id="loading" title="12 · Loading placeholder" note="Cloth for covers, soft bars that breathe for text, one status per region. Same size as the content so nothing jumps.">
    <Pair><Loading covers={2} lines={3} /></Pair>
  </Section>;
}

function ProfilePieces() {
  const person = { display_name: "Ada Reader", avatar_color: "plum" };
  const books = Object.values(BOOKS).map((book, index) => ({ ...book, pinned: index < 2 }));
  const lists = [{ id: 1, name: "Christie, in order", previews: books.slice(0, 3) }, { id: 2, name: "Holiday reads", previews: books.slice(1, 3) }, { id: 3, name: "Kept to myself", previews: [] }];
  return <Section id="profile-pieces" title="14 · Profile pieces" note="Three pieces of the Profile page (13 Dec 2026). The Avatar ring: a conic ring of the six bookcloths and a paper gap, a button named Reading now only when something is being read. ListBubble: a list as a circle with its first three covers fanned. Bookcase: face-out covers on 3px ink shelves, three to a shelf on phones and four from 900px; a pin badge marks a favourite.">
    <Pair>
      <Label>Avatar ring: reading now · nothing to show</Label>
      <div className="bvb-stack"><AvatarRing person={person} reading onOpen={() => {}} /><AvatarRing person={person} /></div>
      <Label>ListBubble: a list, a private list (owner only, with a lock), New</Label>
      <BubbleRow label="Lists">{lists.map((list, index) => <ListBubble key={list.id} list={list} to="/admin/blocks" locked={index === 2} />)}<NewBubble onClick={() => {}} /></BubbleRow>
      <Label>Bookcase: two pinned, then the rest</Label>
      <Bookcase books={books} />
      <Label>Bookcase loading</Label>
      <BookcaseSkeleton />
    </Pair>
  </Section>;
}

export default function Gallery() {
  return <div className="bvb-root bvb-gallery"><Tokens /><Covers /><Cards /><ClubEdges /><Rows /><PickRows /><Buttons /><Chips /><TabsBlock /><Fields /><SelectField /><Menus /><Sheets /><Avatars /><Empties /><Loadings /><Switches /><ProfilePieces /></div>;
}
