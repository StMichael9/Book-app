import { useProfile } from "../profile/profileState.js";
import { useEffect, useRef, useState } from "react";
import { knownSource, trackEvent } from "./events.js";
import { forgetRef, storedRef } from "./refCapture.js";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, BookOpen } from "lucide-react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { getBookById } from "../../api/books.js";
import { getPreferences, savePreferences } from "../../api/preferences.js";
import { requestPasswordReset, resetPassword } from "../../api/auth.js";
import { useReader } from "./readerState.js";
import { errorText, firstImpressionOrder, safeReturnTo, useRequest, validBookId } from "./data.js";
import { snapshotFor } from "../../api/bookCache.js";
import GenrePicker from "./GenrePicker.jsx";
import { useGenres } from "./useGenres.js";
import { ActionLink, BookCover, BookGrid, BookSkeletons, Button, EmptyState, PageFrame, PageHeading, TextLink } from "./primitives.jsx";
import { Button as BlockButton, ChipChoiceGroup, ListRow, ListRows, PersonAvatar } from "../blocks/index.js";
import { EditProfileSheet } from "../profile/ProfileSheets.jsx";
import { SWITCH_YOU } from "./findabilityCopy.js";
import { ConfirmSheet } from "../clubs/ClubSheets.jsx";
import LibraryPage from "../reading/LibraryPage.jsx";
import { useReadingCommand } from "../../hooks/useReadingCommand.js";
import "../../styles/ui-v2/settings.css";
import { getBilling } from "../../api/billing.js";
import PatronSheet from "../billing/PatronSheet.jsx";
import { BECOME_PATRON, BILLING, SUPPORT_BOOKVANE, plansCount } from "../billing/billingCopy.js";
import { PATRON_IDEAS, PATRON_IDEAS_DETAIL } from "../billing/extrasCopy.js";

export function RequireAccount({ children, title }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.isLoading && title && !auth.sessionError) return <PageFrame title={title} />;
  if (auth.isLoading) return auth.sessionError ? null : <section className="bv-container bv-section" role="status"><p className="bv-muted">Checking your account…</p></section>;
  if (!auth.isAuthenticated) return <Navigate replace to={`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`} />;
  return children;
}

// Our own checks on submit (the forms carry noValidate), so the browser's bubbles never show.
const EMAIL_MESSAGE = "Enter an email address, like you@example.com.";
const PASSWORD_MESSAGE = "Use at least 8 characters.";
const looksLikeEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
// A server answer is mapped here and never shown as it came: only a rate limit or an outage keeps its existing message.
const serviceText = (error, fallback) => (error?.status === 429 || error?.status >= 500 || error instanceof TypeError) ? errorText(error, fallback) : fallback;

function FieldError({ id, children }) {
  return children ? <p id={id} className="bv-field-error">{children}</p> : null;
}

function EmailField({ id, error, inputRef, onInput, defaultValue }) {
  return <div className="bv-field"><label htmlFor={id}>Email address</label>
    <input id={id} ref={inputRef} type="email" name="email" autoComplete="email" required placeholder="you@example.com" defaultValue={defaultValue}
      aria-invalid={error ? "true" : undefined} aria-describedby={error ? `${id}-error` : undefined} onInput={onInput} />
    <FieldError id={`${id}-error`}>{error}</FieldError></div>;
}

function PasswordField({ label = "Password", creating = false, error, inputRef, onInput }) {
  const [visible, setVisible] = useState(false);
  const described = [creating && "bv-password-help", error && "bv-password-error"].filter(Boolean).join(" ");
  return <div className="bv-field"><label htmlFor="bv-password">{label}</label><div className="bv-password-wrap">
    <input id="bv-password" ref={inputRef} name="password" type={visible ? "text" : "password"} autoComplete={creating ? "new-password" : "current-password"} maxLength={128} required
      aria-invalid={error ? "true" : undefined} aria-describedby={described || undefined} onInput={onInput} />
    <Button variant="quiet" onClick={() => setVisible((value) => !value)} aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible}>{visible ? "Hide" : "Show"}</Button>
  </div>{creating && <small id="bv-password-help">At least 8 characters.</small>}<FieldError id="bv-password-error">{error}</FieldError></div>;
}

function accountIntent(params) {
  const returnTo = safeReturnTo(params.get("returnTo"), "/home");
  const id = validBookId(params.get("bookId"));
  const status = params.get("save");
  const intent = id && ["want", "owned"].includes(status) && new URL(returnTo, window.location.origin).pathname === `/book/${id}` ? { id, status } : null;
  return { returnTo, intent };
}

function recoveryNavigation(params) {
  const { returnTo, intent } = accountIntent(params);
  const context = new URLSearchParams();
  if (params.has("returnTo")) context.set("returnTo", returnTo);
  if (intent) { context.set("bookId", String(intent.id)); context.set("save", intent.status); }
  return context.size ? `?${context}` : "";
}

const SHELF_COVERS = firstImpressionOrder(snapshotFor("landing")?.items || []).slice(0, 3);

export function AuthPage({ register = false }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { returnTo, intent } = accountIntent(params);
  const pendingBook = useRequest(() => getBookById(intent.id), `pending:${intent?.id || "none"}`, Boolean(intent));
  // The shelf shows three fixed covers from the committed snapshot. It never asks for books, so nothing ever replaces them.
  const covers = intent ? [] : SHELF_COVERS;
  const [pending, setPending] = useState(false);
  const started = useRef(false);
  const [errors, setErrors] = useState({});
  const [typed, setTyped] = useState("");
  const emailRef = useRef(null), passwordRef = useRef(null);
  // A new account with no ?returnTo= or ?save= goes to /welcome; those flows win and skip onboarding.
  const [joined, setJoined] = useState(false);
  const destination = intent ? (() => {
    const url = new URL(returnTo, window.location.origin); url.searchParams.set("save", intent.status); return url.pathname + url.search;
  })() : register && joined && !params.has("returnTo") ? "/welcome" : returnTo;
  useEffect(() => { if (auth.isAuthenticated && !auth.isLoading && !pending) navigate(destination, { replace: true }); }, [auth.isAuthenticated, auth.isLoading, pending, destination, navigate]);
  const clear = name => setErrors(current => current[name] || current.form ? { ...current, [name]: undefined, form: undefined } : current);
  async function submit(event) {
    event.preventDefault(); if (pending) return;
    if (register && !started.current) { started.current = true; trackEvent("register_started", { src: params.get("src") }); }
    const values = new FormData(event.currentTarget);
    const credentials = { email: String(values.get("email")).trim(), password: String(values.get("password")) };
    const problems = {};
    if (!looksLikeEmail(credentials.email)) problems.email = EMAIL_MESSAGE;
    if (register ? credentials.password.length < 8 : !credentials.password) problems.password = register ? PASSWORD_MESSAGE : "Enter your password.";
    if (problems.email || problems.password) { setErrors(problems); (problems.email ? emailRef : passwordRef).current?.focus(); return; }
    setPending(true); setErrors({});
    try {
      if (register) { await auth.register(credentials, { src: knownSource(params.get("src")), ref: storedRef(), emailTips: values.get("email_tips") === "on" }); forgetRef(); setJoined(true); } else await auth.login(credentials);
      navigate(register && !intent && !params.has("returnTo") ? "/welcome" : destination, { replace: true });
    } catch (requestError) {
      const status = requestError?.status;
      if (register && status === 409) { setErrors({ email: "exists" }); emailRef.current?.focus(); }
      else if (status === 422) { setErrors({ password: PASSWORD_MESSAGE }); passwordRef.current?.focus(); }
      else if (!register && status === 401) setErrors({ form: "mismatch" });
      else setErrors({ form: serviceText(requestError, register ? "Your account couldn’t be created. Please try again." : "You couldn’t be signed in. Please try again.") });
    } finally { setPending(false); }
  }
  const switchPath = `${register ? "/login" : "/register"}${params.size ? `?${params}` : ""}`;
  const forgotPath = `/forgot-password${recoveryNavigation(params)}`;
  const emailError = errors.email === "exists"
    ? <>There’s already an account for this email. <TextLink to={`/login${params.size ? `?${params}` : ""}`}>Sign in</TextLink> or <TextLink to={forgotPath} state={typed ? { email: typed } : undefined}>reset your password</TextLink>.</>
    : errors.email;
  const covered = covers.map(book => <div key={book.id} className="bv-hero-cover"><BookCover book={book} hero decorative /></div>);
  return <section className="bv-container"><div className="bv-auth-layout">
    {!intent && covers.length > 0 && <div className="bv-auth-strip" aria-hidden="true"><div className="bv-hero-covers">{covered}</div><div className="bv-shelf-rule" /></div>}
    <aside className="bv-auth-story">
      {intent ? pendingBook.data && <div className="bv-auth-story-cover" aria-hidden="true"><BookCover book={pendingBook.data} priority decorative /></div>
        : covers.length > 0 && <div className="bv-auth-shelf" aria-hidden="true"><div className="bv-hero-covers">{covered}</div><div className="bv-shelf-rule" /></div>}
      <p>Keep track of the books you own and the ones you want to read.</p>
    </aside>
    <div className="bv-auth-card"><PageHeading title={register ? "Create your account" : "Welcome back."}>{register ? <>Free. Your library is private. <TextLink to="/privacy">Privacy</TextLink></> : "Your books are right where you left them."}</PageHeading>
      {intent && <div className="bv-pending-book">{pendingBook.data && <BookCover book={pendingBook.data} priority />}<p><strong>{pendingBook.data?.title || "Your chosen book"}</strong>{register ? `Saves to ${intent.status === "owned" ? "Owned" : "Want to read"} as soon as your account is ready.` : `Ready to save as ${intent.status === "owned" ? "Owned" : "Want to read"} after you sign in.`}</p></div>}
      <form className={register ? "bv-register-form" : undefined} onSubmit={submit} noValidate aria-busy={pending}>
        {errors.form && <p className="bv-field-error" role="alert">{errors.form === "mismatch" ? <>That email and password don’t match. Try again or <TextLink to={forgotPath} state={typed ? { email: typed } : undefined}>reset your password</TextLink>.</> : errors.form}</p>}
        <EmailField id="bv-auth-email" error={emailError} inputRef={emailRef} onInput={event => { setTyped(event.currentTarget.value.trim()); clear("email"); }} />
        <PasswordField creating={register} error={errors.password} inputRef={passwordRef} onInput={() => clear("password")} />
        {register && <label className="bv-tick"><input type="checkbox" name="email_tips" /><span>Send me a few reading tips by email</span></label>}
        {!register && <TextLink to={forgotPath} state={typed ? { email: typed } : undefined}>Forgot password?</TextLink>}
        <Button type="submit" className="bv-full-width" disabled={pending}>{pending ? register ? "Creating your account…" : "Signing in…" : register ? "Create account" : "Sign in"}</Button>
      </form><p className="bv-auth-switch">{register ? "Already have an account? " : "New to Bookvane? "}<TextLink to={switchPath}>{register ? "Sign in" : "Create an account"}</TextLink></p>
      <TextLink to="/browse"><ArrowLeft aria-hidden="true" />Back to books</TextLink>
    </div>
  </div></section>;
}

export function MyBooksPage() {
  const library = useUserBooks();
  if (library.mode === "v3") return <LibraryPage />;
  return <LegacyMyBooksPage />;
}

function LegacyMyBooksPage() {
  const library = useUserBooks();
  const reader = useReader();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") === "owned" ? "owned" : "want";
  const rows = Object.values(library.booksById);
  const loading = !reader.libraryReady || library.loading;
  const items = rows.filter((item) => item.status === status).map((item) => item.book).filter(Boolean);
  return <section className="bv-container"><div className="bv-library-heading"><PageHeading title="My Books">Books you want to read and books you own.</PageHeading><ActionLink to="/browse" variant="secondary"><SearchIcon />Find more</ActionLink></div>
    <div className="bv-tabs" role="tablist" aria-label="Your shelves" onKeyDown={(event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); const next = event.key === "Home" ? "want" : event.key === "End" ? "owned" : status === "want" ? "owned" : "want";
      setParams({ status: next }); event.currentTarget.querySelector(`[data-shelf="${next}"]`)?.focus();
    }}>{["want", "owned"].map((value) => <button key={value} type="button" role="tab" id={`bv-tab-${value}`} data-shelf={value}
      aria-selected={status === value} aria-controls="bv-shelf-panel" tabIndex={status === value ? 0 : -1}
      onClick={() => setParams({ status: value })}>{value === "want" ? "Want to read" : "Owned"}<span>{loading || library.error ? "…" : rows.filter((row) => row.status === value).length}</span></button>)}</div>
    <div id="bv-shelf-panel" role="tabpanel" aria-labelledby={`bv-tab-${status}`}><p className="bv-library-caption bv-muted">{status === "want" ? "Books you want to read." : "Books you own."}</p>
      {loading ? <BookSkeletons /> : library.error ? <EmptyState error icon={BookOpen} title="Your library couldn’t load." action={<Button onClick={library.retryLoad}>Try again</Button>}>Your books may still be saved. Try again before making changes.</EmptyState> : items.length ? <BookGrid books={items} bookshop={status === "want"} /> : <EmptyState icon={BookOpen} title={status === "want" ? "Nothing on Want to read yet." : "No owned books yet."} action={<ActionLink to="/browse">Discover books</ActionLink>}>{status === "want" ? "Find a book and choose Want to read to keep it here." : "Find a book you have and choose I own it to add it here."}</EmptyState>}
    </div>
  </section>;
}

function SearchIcon() { return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6.5" /><path d="m15 15 5 5" /></svg>; }

export function PreferencesPage() {
  const request = useRequest(async () => {
    const preferences = await getPreferences();
    if (!Array.isArray(preferences) || preferences.some((item) => !Number.isInteger(item.tag_id) || !item.tag)) throw new Error("Unable to load preferences.");
    return preferences;
  }, "preferences");
  const genres = useGenres();
  return <section className="bv-container bv-preferences"><PageHeading title="Favourite genres">Books in these genres show first when you browse. Choose as many as you like.</PageHeading>
    {request.loading || genres.loading ? <p className="bv-loading-message" role="status">Loading your saved choices…</p> : request.error ? <EmptyState error title="Your preferences couldn’t load." action={<Button onClick={request.retry}>Try again</Button>}>Your saved preferences haven’t changed. Try again to see your choices.</EmptyState>
      : genres.failed || !genres.genres?.length ? <EmptyState error title="Genres aren’t available right now." action={<Button onClick={genres.retry}>Try again</Button>}>Your saved choices haven’t changed.</EmptyState> : <PreferencesEditor preferences={request.data} genres={genres} />}
  </section>;
}

function PreferencesEditor({ preferences, genres }) {
  const navigate = useNavigate();
  const where = useLocation();
  // Back means the page the reader came from (Settings, usually); a direct link has no history, so it goes to Settings.
  const back = event => { if (where.key === "default" || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return; event.preventDefault(); navigate(-1); };
  const reader = useReader();
  const [selected, setSelected] = useState(() => preferences.map(item => item.tag?.name).filter(key => genres.byKey[key]));
  // Choices that aren't genres (an older mood or theme) are kept as they were; only genres are changed here.
  const kept = preferences.filter(item => !genres.byKey[item.tag?.name]).map(item => item.tag_id);
  const command = useReadingCommand("Your preferences couldn’t be saved. Your choices are still here.");
  const saving = command.pending, error = command.error;
  function submit(event) {
    event.preventDefault();
    command.run(async assertCurrent => {
      const ids = selected.map(key => genres.idFor(key));
      if (ids.some(id => id == null)) throw new Error("Your preferences couldn’t be saved. Your choices are still here.");
      await savePreferences({ tagIds: [...kept, ...ids], sourceText: preferences[0]?.source_text || "" });
      reader.preferencesSaved();
      assertCurrent();
    }, () => {
      reader.announce("Your favourite genres are saved."); navigate("/browse");
    });
  }
  return <form onSubmit={submit} aria-busy={saving}>
      <fieldset className="bv-preference-panel">
        <GenrePicker multiple value={selected} onChange={setSelected} disabled={saving} label="Favourite genres" />
      </fieldset>{error && <p className="bv-field-error" role="alert">{error}</p>}
      <div className="bv-form-actions"><Button type="submit" disabled={saving || !genres.idsReady}>{saving ? "Saving…" : "Save genres"}</Button><TextLink to="/settings" onClick={back}>Back</TextLink></div>
    </form>;
}

export function RecoveryPage({ reset = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const recoveryContext = recoveryNavigation(params);
  const [token, setToken] = useState(() => reset ? new URLSearchParams(location.hash.slice(1)).get("token") : null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [expired, setExpired] = useState(reset && !token);
  const [error, setError] = useState(""), [fieldError, setFieldError] = useState("");
  const fieldRef = useRef(null);
  const incomingToken = reset ? new URLSearchParams(location.hash.slice(1)).get("token") : null;
  if (incomingToken && (incomingToken !== token || done || expired)) {
    setToken(incomingToken); setDone(false); setExpired(false); setError(""); setFieldError("");
  }
  useEffect(() => { if (reset && location.hash) navigate({ pathname: location.pathname, search: location.search }, { replace: true }); }, [reset, location.hash, location.pathname, location.search, navigate]);
  async function submit(event) {
    event.preventDefault(); if (pending || expired) return;
    const values = new FormData(event.currentTarget);
    const email = String(values.get("email") ?? "").trim(), newPassword = String(values.get("password") ?? "");
    const problem = reset ? (newPassword.length < 8 ? PASSWORD_MESSAGE : "") : (looksLikeEmail(email) ? "" : EMAIL_MESSAGE);
    if (problem) { setFieldError(problem); setError(""); fieldRef.current?.focus(); return; }
    setPending(true); setError(""); setFieldError("");
    try {
      if (reset) await resetPassword(token, newPassword); else await requestPasswordReset(email);
      setDone(true);
    } catch (requestError) {
      // Only 400, 404 and 410 mean the link is spent. A 422 is the password itself.
      if (reset && [400, 404, 410].includes(requestError.status)) setExpired(true);
      else if (reset && requestError.status === 422) { setFieldError(PASSWORD_MESSAGE); fieldRef.current?.focus(); }
      else setError(serviceText(requestError, "We couldn’t complete your request. Please try again."));
    } finally { setPending(false); }
  }
  return <section className="bv-container"><div className="bv-narrow">{!done && <TextLink to={`/login${recoveryContext}`}><ArrowLeft aria-hidden="true" />Back to sign in</TextLink>}
    {expired ? <><PageHeading title="This link is no longer valid.">Request a new reset link to get back to your books. Your account is still there.</PageHeading><ActionLink to={`/forgot-password${recoveryContext}`}>Send a new link</ActionLink></> : done ? <>
      <PageHeading title={reset ? "Password updated" : "Check your inbox."}>{reset ? "Your password is updated. You can sign in again." : "If an account exists for that email address, we’ll send a link to reset your password."}</PageHeading>
      {!reset && <p className="bv-notice">Not there yet? Check your spam folder, or try another email address.</p>}<TextLink to={`/login${recoveryContext}`}>Back to sign in</TextLink>{!reset && <Button variant="quiet" onClick={() => setDone(false)}>Try another email address</Button>}
    </> : <><PageHeading title={reset ? "Choose a new password" : "Forgot your password?"}>{reset ? "Choose a new password for your Bookvane account." : "Enter the email address you used for Bookvane. We’ll help you get back to your books."}</PageHeading>
      <form onSubmit={submit} noValidate aria-busy={pending}>{reset ? <PasswordField label="New password" creating error={fieldError} inputRef={fieldRef} onInput={() => setFieldError("")} /> : <EmailField id="bv-recovery-email" error={fieldError} inputRef={fieldRef} onInput={() => setFieldError("")} defaultValue={typeof location.state?.email === "string" ? location.state.email : ""} />}
        {error && <p className="bv-field-error" role="alert">{error}</p>}<Button type="submit" className="bv-full-width" disabled={pending}>{pending ? reset ? "Working…" : "Sending…" : reset ? "Reset password" : "Send reset link"}</Button>
      </form></>}
  </div></section>;
}

// Delete account sits last on Settings, as a danger text button. It asks first, and on success the reader is signed out and sent to the start page.
function DeleteAccount() {
  const auth = useAuth();
  const [open, setOpen] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(""), [fails, setFails] = useState(0);
  const close = () => { setOpen(false); setError(""); };
  async function confirm() {
    setPending(true); setError("");
    try { await auth.deleteAccount(); } catch (failure) {
      // From the third failure, or as soon as the server says to slow down (429), stop asking for another try now and offer a way out.
      const tries = fails + 1;
      setFails(tries);
      setError(tries >= 3 || failure?.status === 429
        ? <>Your account still couldn’t be deleted. Please try again later, or email <a className="bv-text-link" href="mailto:support@bookvane.me">support@bookvane.me</a>.</>
        : "Your account couldn’t be deleted. Please try again.");
      setPending(false);
    }
  }
  return <>
    <BlockButton kind="text" tone="danger" onClick={() => setOpen(true)}>Delete account</BlockButton>
    {open && <ConfirmSheet danger title="Delete your account?" confirmLabel="Delete my account" pending={pending} error={error} onClose={close} onConfirm={confirm}
      text={<>This deletes your books, notes, lists, loans, club posts and profile. Clubs you run pass to another member. It can’t be undone. <TextLink to="/my-data">Download your data</TextLink> first if you want a copy.</>} />}
  </>;
}

// A group on Settings: a small h2 (with an optional plain line under it), then its rows.
function SettingsGroup({ id, title, help, children }) {
  return <section className="bv-settings-group" aria-labelledby={id}><div className="bv-settings-head"><h2 id={id}>{title}</h2>{help && <p>{help}</p>}</div>{children}</section>;
}

// Billing and Become a Patron (approved by Michael, 15 Dec). Only for readers who can buy (the profile says so; admins until go-live), so
// nobody else asks for their billing at all.
function BillingRows() {
  const billing = useRequest(getBilling, "me-billing");
  const [patron, setPatron] = useState(false);
  if (!billing.data?.can_buy) return null;
  const live = (billing.data.entitlements || []).filter(item => item.active || item.status === "past_due");
  return <>
    <ListRows><ListRow title={BILLING} detail={plansCount(live.length)} to="/settings/billing" chevron />
      {billing.data.patron ? (billing.data.patron_ideas > 0 && <ListRow title={PATRON_IDEAS} detail={PATRON_IDEAS_DETAIL} to="/patron" chevron />)
        : <ListRow title={BECOME_PATRON} detail={SUPPORT_BOOKVANE} chevron onClick={() => setPatron(true)} />}</ListRows>
    {patron && <PatronSheet onClose={() => setPatron(false)} />}
  </>;
}

// The profile row: the reader's name (or the @handle, or "Edit profile" until they have one) and a way into Edit profile.
function ProfileRow({ profile }) {
  const [editing, setEditing] = useState(false);
  const title = profile?.display_name || (profile?.handle ? `@${profile.handle}` : "Edit profile");
  return <>
    <ListRows><ListRow lead={profile ? <PersonAvatar person={profile} /> : undefined} title={title} detail={profile?.display_name ? "Your name · seen in your clubs" : undefined} chevron onClick={profile ? () => setEditing(true) : undefined} /></ListRows>
    {profile && <EditProfileSheet profile={profile} open={editing} onClose={() => setEditing(false)} />}
  </>;
}

export function SettingsPage() {
  const settingsHash = useLocation().hash;
  // The My data page links to #bv-set-delete: the page opens with the Delete account button in view.
  useEffect(() => { if (settingsHash === "#bv-set-delete") document.getElementById("bv-set-delete")?.scrollIntoView({ block: "center" }); }, [settingsHash]);
  const auth = useAuth();
  const reader = useReader();
  const library = useUserBooks();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");
  async function logout() {
    setLoggingOut(true); setError("");
    try { await auth.logout(); } catch (requestError) { setError(errorText(requestError, "You couldn’t be signed out. Please try again.")); setLoggingOut(false); }
  }
  const { profile, save } = useProfile() || {};
  // The reading-tips switch moves at once and goes back, with the error line, if saving fails.
  const [tipsChoice, setTipsChoice] = useState(null), [tipsError, setTipsError] = useState("");
  const tipsOn = tipsChoice ?? Boolean(profile?.email_tips);
  async function toggleTips() {
    const next = !tipsOn;
    setTipsChoice(next); setTipsError("");
    try { await save({ email_tips: next }); } catch (requestError) { setTipsError(errorText(requestError, "We couldn’t complete your request. Please try again.")); } finally { setTipsChoice(null); }
  }
  const name = profile?.display_name || (profile?.handle ? `@${profile.handle}` : "");
  const dataLinks = library.readingExport || library.privacyControls || library.libraryExport, importLink = library.libraryImport && !library.readOnly;
  return <section className="bv-container"><div className="bv-settings"><PageHeading title="Settings" />
    <ProfileRow profile={profile} />
    {auth.isAuthenticated && profile?.can_buy && <BillingRows />}
    <SettingsGroup id="bv-set-reading" title="Reading"><ListRows><ListRow title="Favourite genres" detail="The genres you like best" to="/preferences" chevron />
      <ListRow title="Reading tips by email" detail="A few short emails in your first weeks. Turn off any time." error={tipsError}
        toggle={{ checked: tipsOn, busy: !profile, onChange: toggleTips }} /></ListRows></SettingsGroup>
    <SettingsGroup id="bv-set-theme" title="Theme"><ChipChoiceGroup label="Theme" name="theme" value={reader.themeChoice} onChange={reader.chooseTheme}
      options={[{ value: "device", label: "Match device" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} /></SettingsGroup>
    {(dataLinks || importLink) && <SettingsGroup id="bv-set-data" title="Your data">
      <ListRows>{dataLinks && <ListRow title="Your reading data" detail="Download your books and notes, or delete your account." to="/my-data" chevron />}
        {importLink ? <ListRow title="Import from Goodreads or StoryGraph" to="/my-books/import" chevron /> : <ListRow title={SWITCH_YOU} to="/switch" chevron />}</ListRows></SettingsGroup>}
    <div className="bvb-shape-out">{name && <span>Signed in as {name}</span>}<BlockButton kind="text" busy={loggingOut} onClick={logout}>{loggingOut ? "Signing out…" : "Sign out"}</BlockButton></div>
    <div className="bv-settings-end">
      {!library.readOnly && <div id="bv-set-delete"><DeleteAccount /></div>}
      {error && <p className="bv-field-error" role="alert">{error}</p>}
    </div>
  </div></section>;
}
