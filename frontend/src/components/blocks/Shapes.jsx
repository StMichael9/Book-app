import { useState } from "react";
import { Avatar, AvatarStack, BookCard, Button, Chip, ChipChoiceGroup, ChipRow, Cover, ListRow, ListRows, Menu, SheetPanel, Tabs, TextField } from "./index.js";
import { BOOKS, CLUB, PEOPLE, SHAPE_BOOKS } from "./galleryData.js";

// The five approved page shapes (Book, Club, List, Settings, Sheet) as compositions of the blocks, with sample data. Each shape is a fixed
// order: header, one main action, sections, and everything else in the menu. Sections are separated by space and type, not cards.
const [OUT, FIRE, THINGS, CIRCE, RED, MONEY] = SHAPE_BOOKS;
const MENU = [{ id: "pin", label: "Pin to Up next" }, { id: "lend", label: "Lend this book" }, { id: "list", label: "Add to a list" }, { id: "remove", label: "Remove from My Books", danger: true }];

function Shape({ id, number, title, rules, children }) {
  return <section className="bvb-gallery-section" id={id} aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{`Shape ${number} · ${title}`}</h2><p className="bvb-gallery-note">{rules}</p>{children}</section>;
}

function Head({ title, more, children }) {
  return <div className="bvb-shape-sechead"><div><h3 className="bvb-shape-h3">{title}</h3>{children && <p className="bvb-shape-sub">{children}</p>}</div>{more && <Button kind="text">{more}</Button>}</div>;
}

function BookShape() {
  const [shelf, setShelf] = useState("want");
  return <Shape id="shape-book" number="1" title="Book" rules="Order: cover and title, the facts line, one main action with the ⋯ menu beside it, the shelf choice, About this book, then more by the author.">
    <div className="bvb-shape">
      <div className="bvb-shape-bookhead"><Cover book={BOOKS.hellbent} size="l" priority />
        <div className="bvb-shape-bookinfo"><h3 className="bvb-shape-title">Hellbent</h3><p className="bvb-shape-author">Gregg Hurwitz</p><p className="bvb-shape-facts">Thriller · 2018 · 406 pages</p>
          <div className="bvb-stack"><Button kind="primary">Start reading</Button><Menu label="Options for Hellbent" items={MENU} /></div></div></div>
      <div><p className="bvb-shape-help">Want it, or already own it? Choose a shelf for this book.</p>
        <ChipChoiceGroup label="Shelf" name="shelf" value={shelf} onChange={setShelf} options={[{ value: "want", label: "Want to read" }, { value: "own", label: "Owned" }]} /></div>
      <div><Head title="About this book" /><p className="bvb-shape-body">Evan Smoak, the Nowhere Man, takes on his most dangerous mission yet, and the people he trusts most are the ones who could bring him down.</p></div>
      <div><Head title="More by Gregg Hurwitz" more="See all" /><div className="bvb-strip">{[OUT, FIRE].map(book => <BookCard key={book.id} book={book} to="/browse" />)}</div></div>
    </div>
  </Shape>;
}

function ClubShape() {
  const tabs = [{ id: "discussion", label: "Discussion", count: 3 }, { id: "books", label: "Books" }, { id: "members", label: "Members", count: 7 }];
  return <Shape id="shape-club" number="2" title="Club" rules="Order: the club name and members, one main action, tabs, then the tab's sections. Reactions and replies are not designed yet.">
    <div className="bvb-shape">
      <div className="bvb-shape-head"><h3 className="bvb-shape-title">{CLUB}</h3><AvatarStack people={PEOPLE} total={7} /><p className="bvb-shape-sub">7 members · 5 reading this month</p>
        <div className="bvb-stack"><Button kind="primary">Plan a meeting</Button><Menu label={`Options for ${CLUB}`} items={[{ id: "leave", label: "Leave this club", danger: true }]} /></div></div>
      <Tabs label={`${CLUB} sections`} tabs={tabs}>{() => <div className="bvb-shape">
        <div><Head title="This week" /><BookCard book={BOOKS.piranesi} kind="wide" to="/browse" progress={{ value: 62, label: "Page 140 of 224" }} meta="Page 140 of 224" action={<Button kind="secondary" size="compact">Update progress</Button>} /></div>
        <div><Head title="Next meeting" /><ListRows><ListRow title="Thursday 18 December, 7:30 pm" detail="At Amara’s · 6 going" chevron to="/browse" /></ListRows></div>
        <div><Head title="Choose the next book" /><ListRows>{[CIRCE, RED].map(book => <ListRow key={book.id} lead={<Cover book={book} size="xs" />} title={book.title} detail={book.authors[0].name} action={<Button kind="text" size="compact">Vote</Button>} />)}</ListRows></div>
      </div>}</Tabs>
    </div>
  </Shape>;
}

function ListShape() {
  return <Shape id="shape-list" number="3" title="List" rules="Order: a page title and one subline, then sections. Each section has a heading, an optional See all or Edit as text, and one kind of content: a swipe row, a grid or rows. No boxes around sections; only Reading now keeps its wide card.">
    <div className="bvb-shape">
      <div><h3 className="bvb-shape-title">Good evening, Saint</h3><p className="bvb-shape-sub">You’re reading 3 books</p></div>
      <div><Head title="Reading now" more="See all" /><div className="bvb-strip bvb-strip--wide">
        <BookCard book={BOOKS.hellbent} kind="wide" to="/browse" progress={{ value: 86, label: "Page 350 of 406" }} meta="Page 350 of 406" action={<Button kind="secondary" size="compact">Update progress</Button>} />
        <BookCard book={THINGS} kind="wide" to="/browse" progress={{ value: 12, label: "Page 26 of 209" }} meta="Page 26 of 209" action={<Button kind="secondary" size="compact">Update progress</Button>} /></div></div>
      <div><Head title="On loan" /><ListRows><ListRow lead={<Cover book={BOOKS.ego} size="xs" />} title="Ego is the Enemy" detail="Lent to Kamara · due back 2 Dec · Overdue" action={<Button kind="text" size="compact">Remind</Button>} /></ListRows></div>
      <div><Head title="Up next" more="Edit">Pinned by you · 2 of 5</Head><div className="bvb-strip">{[OUT, FIRE].map(book => <BookCard key={book.id} book={book} to="/browse" meta="Want to read" action={<Button kind="text" size="compact">Start reading</Button>} />)}</div></div>
      <div><Head title="My Books" /><div className="bvb-shape-toolrow"><Tabs label="Shelf" tabs={[{ id: "all", label: "All", count: 24 }, { id: "reading", label: "Reading", count: 4 }, { id: "want", label: "Want to read", count: 12 }]} defaultValue="want" /><Menu label="Options for My Books" items={[{ id: "add", label: "Add a book" }, { id: "import", label: "Import books" }]} /></div>
        <div className="bvb-grid">{[CIRCE, RED, MONEY, OUT].map(book => <BookCard key={book.id} book={book} to="/browse" />)}</div></div>
      <div><Head title="Discover" /><TextField label="Find a book" type="search" placeholder="Title or author" /><div className="bvb-shape-gap"><ChipRow label="Genres">{["All genres", "Fantasy", "Science fiction", "Mystery & crime"].map((name, index) => <Chip key={name} selected={index === 0}>{name}</Chip>)}</ChipRow></div>
        <div className="bvb-grid">{[CIRCE, MONEY].map((book, index) => <BookCard key={book.id} book={book} to="/browse" mark={{ pressed: index === 1, onToggle: () => {} }} />)}</div></div>
    </div>
  </Shape>;
}

function SettingsShape() {
  const [tips, setTips] = useState(true), [theme, setTheme] = useState("device");
  return <Shape id="shape-settings" number="4" title="Settings" rules="Order: a page title, then groups. Each group has a heading and its rows. Rows open something (chevron), show a value, or switch something on or off. A choice of one from a few is chips. Leaving or deleting is last, as quiet text, and confirmed in a sheet.">
    <div className="bvb-shape">
      <h3 className="bvb-shape-title">Settings</h3>
      <ListRows><ListRow lead={<Avatar name="Saint" colour="ink" />} title="Saint" detail="Your profile" to="/browse" chevron /></ListRows>
      <div><Head title="Reading" /><ListRows><ListRow title="Favourite genres" detail="Fantasy, Thriller, Horror" to="/browse" chevron /><ListRow title="Reading tips by email" detail="A few short emails in your first weeks. Turn off any time." toggle={{ checked: tips, onChange: setTips }} /></ListRows></div>
      <div><Head title="Theme" /><ChipChoiceGroup label="Theme" name="theme" value={theme} onChange={setTheme} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "device", label: "Match device" }]} /></div>
      <div><Head title="Your data" /><ListRows><ListRow title="Your reading data" detail="Download your books and notes, or delete your account." to="/browse" chevron /><ListRow title="Import from Goodreads or StoryGraph" to="/browse" chevron /></ListRows></div>
      <div className="bvb-shape-out"><span>Signed in as Saint</span><Button kind="text">Sign out</Button></div>
    </div>
  </Shape>;
}

function SheetShape() {
  return <Shape id="shape-sheet" number="5" title="Sheet" rules="Order: grabber, title, one plain line if needed, the fields, then one action bar: the main button full width and Cancel under it. A confirm names the action, says what happens, and is the only place a red filled button appears.">
    <div className="bvb-shape bvb-shape--sheets">
      <SheetPanel title="Lend this book" primary={{ label: "Lend" }} phone><p className="bvb-shape-body">Only you see who has it.</p><TextField label="Who are you lending it to?" defaultValue="Kamara" /><TextField label="Due back (optional)" defaultValue="Thu 18 December" className="bvb-shape-gap" /></SheetPanel>
      <SheetPanel title="Delete this list?" primary={{ label: "Delete list", danger: true }} phone><p className="bvb-shape-body">The books stay in your library.</p></SheetPanel>
    </div>
  </Shape>;
}

export default function Shapes() { return <div className="bvb-root bvb-gallery"><BookShape /><ClubShape /><ListShape /><SettingsShape /><SheetShape /></div>; }
