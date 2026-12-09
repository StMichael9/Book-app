import { useState } from "react";
import { ChevronLeft, Lock, Pin } from "lucide-react";
import { Avatar, AvatarStack, BookCard, BookEdge, Button, Chip, ChipChoiceGroup, ChipRow, Cover, ListRow, ListRows, Menu, RowIcon, SheetPanel, Tabs, TextField } from "./index.js";
import { ADD_TO_CALENDAR, CHOOSE_NEXT_BOOK, EDIT_CLUB, INVITE_PEOPLE, LEAVE_CLUB, NEXT_MEETING, READING_PLAN, REPORTED_POSTS, RSVP_CHOICES, THIS_WEEK, UPDATE_MY_PAGE, VOTE, newPosts, nextPart, youreOn } from "../clubs/clubCopy.js";
import DateTile from "../clubs/DateTile.jsx";
import { BOOKS, BOOK_COLOUR, CLUB_COLOUR, PEOPLE, SHAPE_BOOKS } from "./galleryData.js";

// The five approved page shapes (Book, Club, List, Settings, Sheet) as compositions of the blocks, with sample data. Each shape is a fixed
// order: header, one main action, sections, and everything else in the menu. Sections are separated by space and type, not cards.
const [OUT, FIRE, THINGS, CIRCE, RED, MONEY] = SHAPE_BOOKS;

function Shape({ id, number, title, rules, children }) {
  return <section className="bvb-gallery-section bvb-shape-section" id={id} aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{`Shape ${number} · ${title}`}</h2><p className="bvb-gallery-note">{rules}</p>{children}</section>;
}

function Head({ title, more, children }) {
  return <div className="bvb-shape-sechead"><div><h3 className="bvb-shape-h3">{title}</h3>{children && <p className="bvb-shape-sub">{children}</p>}</div>{more && <Button kind="text">{more}</Button>}</div>;
}

const BOOK_MENU = [{ id: "pin", label: "Pin to Up next" }, { id: "lend", label: "Lend this book" }, { id: "borrowed", label: "I borrowed this" }, { id: "list", label: "Add to a list" }, { id: "edit", label: "Edit dates and page count" }, { id: "remove", label: "Remove from My Books", danger: true }];
const CLUB_NAME = "Thursday Readers";
const CLUB_MENU = [{ id: "invite", label: INVITE_PEOPLE }, { id: "edit", label: EDIT_CLUB }, { id: "plan", label: READING_PLAN }, { id: "reported", label: REPORTED_POSTS }, { id: "leave", label: LEAVE_CLUB, danger: true }];

// A bar: a back text button on the left, the ⋯ menu on the right.
function Bar({ back, label, items }) {
  return <div className="bvb-shape-bar"><Button kind="text" className="bvb-shape-back"><ChevronLeft aria-hidden="true" />{back}</Button><Menu label={label} items={items} /></div>;
}

function BookShape() {
  const notes = [["7 Dec · p. 380", "This book was absolutely sensational. Evan’s hardened armor is slowly falling apart, revealing pieces of humanity."], ["4 Dec · p. 360", "Mia got Evan out of character, causing him to say some things that sent Joey running."], ["1 Dec · p. 350", "Evan becoming more of a father figure: who he needs to be for Joey, and what Jack was for him."]];
  const days = [["7 Dec", "Page 360 to 380"], ["4 Dec", "Page 350 to 360"], ["1 Dec", "Page 340 to 350"], ["28 Nov", "Page 313 to 340"], ["26 Nov", "Page 274 to 313"]];
  return <Shape id="shape-book" number="1" title="Book" rules="The reading page. Order: a bar, a hero with the cover and identity, the progress and its one primary button, then Notes, Your reading and About this book. Everything else is in ⋯. On desktop the cover and identity sit in a sticky column beside the content.">
    <div className="bvb-shape bvb-book">
      <div className="bvb-book-hero" style={{ "--bvb-wash": BOOK_COLOUR }}>
        <Bar back="My Books" label="Options for Hellbent" items={BOOK_MENU} />
        <div className="bvb-book-id"><Cover book={BOOKS.hellbent} size="l" priority /><div className="bvb-book-name"><h3 className="bvb-shape-title">Hellbent</h3><p className="bvb-shape-author">Gregg Hurwitz</p><p className="bvb-shape-state">Reading</p></div></div>
      </div>
      <div className="bvb-book-main">
        <div><BookEdge value={93.6} label="Page 380 of 406" ticks={[66, 67.5, 75, 77, 84, 86, 88.7, 93.6]} />
          <p className="bvb-shape-pline"><span><b>Page 380</b> of 406 · 94%</span><span>started 13 Nov</span></p>
          <div className="bvb-shape-save"><TextField label="Page or %" labelHidden placeholder="Page or %" /><Button kind="primary">Save page</Button></div>
          <div className="bvb-stack"><Button kind="text">Finish book</Button><Button kind="text">Pause reading</Button></div></div>
        <div><Head title="Notes" more="See all" /><ListRows>{notes.map(([when, text]) => <ListRow key={when} title={when} detail={text} />)}</ListRows></div>
        <div><Head title="Your reading" more="See all" /><ListRows>{days.map(([day, text]) => <ListRow key={day} title={text} detail={day} />)}</ListRows></div>
        <ListRows><ListRow title="About this book" detail="Details, editions, page count" to="/browse" chevron /></ListRows>
      </div>
    </div>
  </Shape>;
}

function ClubShape() {
  const [answer, setAnswer] = useState("going");
  const tabs = [{ id: "discussion", label: "Discussion", count: newPosts(2) }, { id: "books", label: "Books" }, { id: "members", label: "Members" }];
  const meeting = cls => <div className={cls}><Head title={NEXT_MEETING} />
    <ListRows><ListRow lead={<DateTile weekday="Thu" day="11" />} title="Thursday 11 December, 7pm" detail="Video call · 4 going · 1 maybe" /></ListRows>
    <div className="bvb-shape-gap"><ChipChoiceGroup label="Your answer" name="rsvp" value={answer} onChange={setAnswer} options={RSVP_CHOICES.map(([value, label]) => ({ value, label }))} /></div>
    <Button kind="text">{ADD_TO_CALENDAR}</Button></div>;
  const vote = cls => <div className={cls}><Head title={CHOOSE_NEXT_BOOK}>Vote closes Fri 19 Dec</Head>
    <ListRows>{[["Never Let Me Go", "Kazuo Ishiguro", "4 votes", SHAPE_BOOKS[5], true], ["Circe", "Madeline Miller", "2 votes", CIRCE, false], ["The Bee Sting", "Paul Murray", "1 vote", RED, false]].map(([title, author, votes, book, mine]) =>
      <ListRow key={title} lead={<Cover book={{ ...book, title }} size="xs" />} title={title} detail={`${author} · ${votes}`} action={<Button kind={mine ? "secondary" : "text"} size="compact" aria-pressed={mine}>{mine ? "Voted" : VOTE}</Button>} />)}</ListRows></div>;
  const post = (name, colour, meta, text, pinned) => <ListRow key={name + meta} full lead={<Avatar name={name} colour={colour} size="m" />}
    title={<>{name} <span className="bvb-shape-meta">{meta}</span></>} detail={<>{pinned && <span className="bvb-shape-pin"><Pin aria-hidden="true" />Pinned</span>}{text}</>} />;
  return <Shape id="shape-club" number="2" title="Club" rules="Order: a bar, a hero with the club colour, a fan of covers, the name and the members, then This week with its one primary, Next meeting, and the tabs. The vote is in the Books tab on phones and in the right column on desktop. Reactions and replies are not designed yet.">
    <div className="bvb-shape bvb-club">
      <div className="bvb-book-hero" style={{ "--bvb-wash": CLUB_COLOUR }}>
        <Bar back="Clubs" label={`Options for ${CLUB_NAME}`} items={CLUB_MENU} />
        <div className="bvb-club-id"><div className="bvb-fan">{[BOOKS.piranesi, CIRCE, RED].map((book, index) => <Cover key={book.id} book={book} size="s" className={`bvb-fan-${index}`} />)}</div>
          <h3 className="bvb-shape-title">{CLUB_NAME}</h3><div className="bvb-stack"><AvatarStack people={PEOPLE} total={7} /><span className="bvb-shape-sub">7 members</span></div></div>
      </div>
      <div className="bvb-club-grid">
        <div className="bvb-club-main">
          <div><Head title={THIS_WEEK} /><BookCard book={BOOKS.piranesi} kind="wide" to="/browse" progress={{ value: 34, label: "You’re on page 92 of 272", readTo: 38.6 }}
            meta={<><b>{youreOn(92)}</b> {nextPart("p. 105", "Thu 11 Dec")}</>} action={<Button kind="primary" className="bvb-shape-wide">{UPDATE_MY_PAGE}</Button>} /></div>
          {meeting("bvb-only-phone")}
          <Tabs label="Club sections" tabs={tabs}>{id => id === "discussion" ? <ListRows>
            {post("Kamara", "rust", "no spoilers · 2d", "Questions for Thursday: what does the House want from him, and do we trust the Other?", true)}
            {post("Amara", "sage", "up to p. 88 · 5h", "The statues! I keep picturing the minotaur in the rain. Anyone else reading it slowly on purpose?")}
            {post("You", "ink", "up to p. 60 · 1d", "Loving how calm it is, even when nothing makes sense yet.")}
            <ListRow lead={<RowIcon icon={Lock} />} title="2 posts further on, from p. 120" /></ListRows>
            : id === "books" ? <><div className="bvb-only-phone">{vote("")}</div><ListRows className="bvb-only-desk">{[BOOKS.piranesi, CIRCE].map(book => <ListRow key={book.id} lead={<Cover book={book} size="xs" />} title={book.title} detail={book.authors[0].name} />)}</ListRows></>
              : <ListRows>{PEOPLE.slice(0, 4).map(person => <ListRow key={person.name} lead={<Avatar name={person.name} colour={person.colour} />} title={person.name} />)}</ListRows>}</Tabs>
        </div>
        <aside className="bvb-club-aside bvb-only-desk">{meeting("")}{vote("")}</aside>
      </div>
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
      <div><Head title="Up next" more="Edit">Pinned by you · 2 of 5</Head><div className="bvb-strip">{[OUT, FIRE].map((book, index) => <BookCard key={book.id} book={book} rank={index + 1} to="/browse" meta="Want to read" action={<Button kind="text" size="compact">Start reading</Button>} />)}</div></div>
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
