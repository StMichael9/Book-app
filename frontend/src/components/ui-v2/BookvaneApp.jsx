import { trackEvent } from "./events.js";
import { watchOpening } from "../../problems.js";
import { useRefCapture } from "./refCapture.js";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, BookOpen, Bookmark, House, Search, User, Users } from "lucide-react";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { ReaderProvider } from "./ReaderContext.jsx";
import { useReader } from "./readerState.js";
import { SettingsPage, AuthPage, MyBooksPage, PreferencesPage, RecoveryPage, RequireAccount } from "./AccountPages.jsx";
import { BookPage, BrowsePage } from "./DiscoveryPages.jsx";
import LandingPage from "./landing/LandingPage.jsx";
import AuthorPage from "./AuthorPage.jsx";
import SwitchPage from "./SwitchPage.jsx";
import BorrowerPage from "../lending/BorrowerPage.jsx";
import { ActionLink, BookCover, Button, EmptyState, LibraryWarning, NativeDialog, TextLink } from "./primitives.jsx";
import { safeReturnTo } from "./data.js";
import SearchSuggest from "./SearchSuggest.jsx";
import { likelySignedIn } from "../../api/bookCache.js";
import { checkService, isServiceDown } from "../../api/client.js";
import { usePageWarmers } from "./pagePrefetch.js";
import WelcomePage from "../onboarding/WelcomePage.jsx";
import ReadingLifePage from "../reading/life/ReadingLifePage.jsx";
import RouteErrorBoundary from "./RouteErrorBoundary.jsx";
import { useUserBooks } from "../../hooks/UserBooksContext.jsx";
import { PrivateBookPage, ReadingGate, ReadingHomePage, ReadingWorkspacePage, StartReadingPage } from "../reading/ReadingPages.jsx";
import { ReadingDataPage, ReadingPrivacyPage } from "../reading/ReadingDataControls.jsx";
import { PersonAvatar } from "../blocks/index.js";
import { ProfileProvider } from "../profile/ProfileContext.jsx";
import { useProfile } from "../profile/profileState.js";
import { ProfileHubPage, ProfileListPage, ProfilePrompt, PublicListPage, PublicProfilePage } from "../profile/ProfilePages.jsx";
import ReadingDraftProvider from "../reading/ReadingDraftProvider.jsx";
import LibraryNavigationProvider from "../reading/LibraryNavigationProvider.jsx";
import ClubPage from "../clubs/ClubPage.jsx";
import ClubsListPage from "../clubs/ClubsListPage.jsx";
import JoinClubPage from "../clubs/JoinClubPage.jsx";
import ScanButton from "./ScanButton.jsx";
import ScanProvider from "./ScanProvider.jsx";
import { NAV_CLUBS } from "./findabilityCopy.js";
import { useClubsHaveNew } from "../clubs/WithClub.jsx";
import { HAS_NEW_LABEL } from "../clubs/clubCopy.js";
import { useMenuFit } from "./useMenuFit.js";
import "../../styles/ui-v2/tokens.css";
import "../../styles/ui-v2/bookvane.css";
import "../../styles/ui-v2/refinement.css";
import { usePagePreload } from "./pagePreload.js";
import "../../styles/ui-v2/search-suggest.css";
import "../../styles/ui-v2/landing.css";
import "../../styles/ui-v2/profile.css";
import "../../styles/ui-v2/profile-page.css";

const loadLibraryImportPage = () => import("../reading/imports/LibraryImportPage.jsx");
const LibraryImportPage = lazy(loadLibraryImportPage);
const AdminPage = lazy(() => import("./AdminPage.jsx"));
const BillingPage = lazy(() => import("../billing/BillingPage.jsx"));
const PatronIdeasPage = lazy(() => import("../billing/PatronIdeasPage.jsx"));
const PricingPage = lazy(() => import("../billing/PricingPage.jsx"));
const TermsPage = lazy(() => import("../billing/TermsPage.jsx"));
const BlocksGalleryPage = lazy(() => import("../blocks/BlocksGalleryPage.jsx"));
const ShapesPage = lazy(() => import("../blocks/ShapesPage.jsx"));
// Once the page is idle, fetch the one split-off route so opening it later never waits on a download.
const preloadRoutes = () => { loadLibraryImportPage().catch(() => {}); };

// Signed in, or about to be: the account check hasn't answered yet but this browser was signed in last time. The header's links
// follow this, so they never change while the page loads.
function useSignedIn() {
  const auth = useAuth();
  const [hint] = useState(likelySignedIn);
  return auth.isAuthenticated || (auth.isLoading && hint);
}

// The Bookvane mark, drawn inline so it follows the app's theme: ink is currentColor and the ribbon is rust (one colour in dark).
// The full mark (with the page lines) is for the desktop header; the small mark drops them and reads better at 25px and below.
const B_SHAPE = "M22 30 38.4 37.3v54L22 84z", B_SLANT = "matrix(1 -.24 0 1 0 9.6)", B_RIBBON = "M48 43h10.5v17L53.25 55.5 48 60z";
const B_BOWLS = "h21c10.5 0 17 6.5 17 14 0 6-3.5 10-8.5 11.5C79 65.5 85 71.5 85 79c0 8-6.5 13-18 13H{x}zM45 43h15c4.5 0 7 4 7 9s-2.5 9-7 9H45zM45 66h18.5c5.5 0 9 4 9 10s-3.5 10-9 10H45z";
function BrandMark({ small = false }) {
  const x = small ? 37 : 41;
  return <svg className={`bv-brand-mark bv-brand-mark--${small ? "small" : "full"}`} viewBox={small ? "19.5 28 67 67" : "14 16 78 78"} aria-hidden="true" focusable="false">
    <path fill="currentColor" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" d={B_SHAPE} />
    {!small && <path fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" d="M26 29.05 60 20.9M37 32.6 66 25.6" />}
    <g transform={B_SLANT}><path fill="currentColor" fillRule="evenodd" d={`M${x} 38${B_BOWLS.replace("{x}", x)}`} /><path className="bv-brand-ribbon" d={B_RIBBON} /></g>
  </svg>;
}

function Brand({ footer = false }) {
  const signedIn = useSignedIn();
  return <Link className="bv-brand" to={signedIn ? "/home" : "/"} aria-label="Bookvane home">{!footer && <BrandMark />}<BrandMark small /><span>Bookvane</span></Link>;
}

// The reader's own avatar, for the header and the You tab. It follows the profile once that has loaded.
function MyAvatar({ size }) { return <PersonAvatar person={useProfile()?.profile} size={size} />; }
// In the header: an empty circle until the profile has loaded, then the reader's own avatar (never the book icon in between).
function HeaderAvatar() {
  const profile = useProfile()?.profile;
  return profile ? <MyAvatar size="m" /> : <span className="bv-avatar bv-avatar--empty" aria-hidden="true" style={{ "--bv-avatar-size": "32px" }} />;
}

// Header search, desktop only. Enter runs the same search Discover runs; an empty Enter does nothing.
function HeaderSearch() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  return <form className="bv-header-search" role="search" onSubmit={event => {
    event.preventDefault();
    const query = text.trim();
    if (query) navigate(`/browse?${new URLSearchParams({ q: query })}`);
  }}><SearchSuggest value={text} onChange={setText} onSeeAll={() => { const query = text.trim(); if (query) navigate(`/browse?${new URLSearchParams({ q: query })}`); }}
    inputProps={{ type: "search", "aria-label": "Search books", placeholder: "Search books", enterKeyHint: "search", maxLength: 200 }}><Search aria-hidden="true" /></SearchSuggest></form>;
}

// On a phone the top bar hides when you scroll down and returns when you scroll up. With reduced motion it stays put.
// Phones (refresh H, mock 8, approved by Michael 6 Dec 2026): the bar stays, and once the page's large heading has scrolled under it the
// bar turns translucent and shows that heading small and centred, as iOS does. Returns the heading's words, or "" while it is in view.
// The small title is decorative (the heading itself stays in the page), and the location resets it.
function useCollapsedTitle(pathname) {
  const [title, setTitle] = useState("");
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 700px)");
    let waiting = false;
    const check = () => {
      waiting = false;
      const heading = phone.matches ? document.querySelector("main h1") : null;
      const under = heading && heading.getBoundingClientRect().bottom < 56;
      const words = under ? heading.textContent.trim() : "";
      setTitle(current => (current === words ? current : words));
    };
    const onScroll = () => { if (!waiting) { waiting = true; requestAnimationFrame(check); } };
    check();
    window.addEventListener("scroll", onScroll, { passive: true });
    phone.addEventListener?.("change", check);
    return () => { window.removeEventListener("scroll", onScroll); phone.removeEventListener?.("change", check); };
  }, [pathname]);
  return title;
}
// Signed-out visitors get the plain person icon; the avatar belongs to a signed-in reader (the header follows the same rule).
function YouIcon() { return useAuth().isAuthenticated ? <MyAvatar size="s" /> : <User aria-hidden="true" />; }

function Header() {
  const auth = useAuth();
  const signedIn = useSignedIn();
  const location0 = useLocation(), collapsed = useCollapsedTitle(location0.pathname);
  const warm = usePageWarmers();
  const warmProps = to => ({ onPointerEnter: () => warm(to), onFocus: () => warm(to), onTouchStart: () => warm(to) });
  const location = useLocation();
  const discover = ["/", "/browse"].includes(location.pathname) || location.pathname.startsWith("/book/") || location.pathname.startsWith("/author/");
  const library = location.pathname.startsWith("/my-books");
  const clubs = location.pathname === "/clubs" || location.pathname.startsWith("/clubs/");
  const home = location.pathname === "/home";
  const clubsNew = useClubsHaveNew(signedIn);
  // A quiet dot on Clubs when something is new in one of the reader's clubs; the hidden words carry it for screen readers.
  const newMark = clubsNew ? <><span className="bv-new-dot" aria-hidden="true" /><span className="bv-sr-only">{HAS_NEW_LABEL}</span></> : null;
  const account = location.pathname === "/profile" || location.pathname.startsWith("/profile/") || location.pathname === "/settings" || location.pathname === "/settings/billing" || location.pathname === "/reading-life";
  const authScreen = ["/login", "/register", "/forgot-password", "/reset-password"].includes(location.pathname);
  const publicLanding = ["/", "/switch"].includes(location.pathname) && !auth.isAuthenticated;
  const loanLink = location.pathname.startsWith("/l/");
  const mobileNav = useRef(null);
  useMenuFit(mobileNav, [publicLanding, signedIn]);
  useLayoutEffect(() => {
    const nav = mobileNav.current, root = nav?.closest(".bv-root");
    if (!nav || !root) return undefined;
    let active = true;
    const measure = () => {
      if (!active) return;
      const height = nav.getBoundingClientRect().height;
      // Keep clearance when the keyboard temporarily hides the navigation.
      if (height > 0) root.style.setProperty("--bv-mobile-nav-clearance", `${Math.ceil(height) + 8}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    measure();
    return () => { active = false; observer.disconnect(); root.style.removeProperty("--bv-mobile-nav-clearance"); };
  }, [publicLanding]);
  if (loanLink) return <header className="bv-header"><div className="bv-container bv-header-inner"><Brand /></div></header>;
  return <><header className={`bv-header${collapsed ? " is-collapsed" : ""}${signedIn ? "" : " bv-header--guest"}${home && signedIn ? " bv-header--band" : ""}`}><div className="bv-container bv-header-inner"><Brand />
    <span className="bv-header-title" aria-hidden="true">{collapsed}</span>
    <nav className="bv-desktop-nav" aria-label="Main navigation">{signedIn && <Link className={home ? "bv-active" : ""} aria-current={home ? "page" : undefined} to="/home" {...warmProps("/home")}>Home</Link>}<Link className={discover && !publicLanding ? "bv-active" : ""} aria-current={discover && !publicLanding ? "page" : undefined} to="/browse" {...warmProps("/browse")}>Discover</Link><Link className={library ? "bv-active" : ""} aria-current={library ? "page" : undefined} to="/my-books" {...warmProps("/my-books")}>My Books</Link>{signedIn && <Link className={clubs ? "bv-active" : ""} aria-current={clubs ? "page" : undefined} to="/clubs" {...warmProps("/clubs")}>{NAV_CLUBS}{newMark}</Link>}</nav>
    <div className={`bv-header-actions${signedIn ? "" : " bv-header-actions--guest"}`}>{/* Discover has its own search box, so the header leaves it out there. */}{!authScreen && !["/", "/browse"].includes(location.pathname) && <HeaderSearch />}{signedIn && !authScreen && <ScanButton />}
      {(!authScreen || (!signedIn && !auth.isLoading && !auth.sessionError)) && (auth.isLoading && auth.sessionError ? <span className="bv-header-check" role="status">Account unavailable</span> : signedIn ? <Link className="bv-header-avatar" to="/profile" aria-label="Your profile"><HeaderAvatar /></Link> : auth.isLoading ? <span className="bv-header-check" role="status">{auth.sessionError ? "Account unavailable" : "Checking account…"}</span> : <>{!["/login", "/register"].includes(location.pathname) && <TextLink to="/login">Sign in</TextLink>}{location.pathname !== "/register" && <ActionLink variant="secondary" to={publicLanding ? `/register?src=${location.pathname === "/switch" ? "switch" : "landing"}` : "/register"}>Join free</ActionLink>}</>)}
    </div>
  </div></header>{!publicLanding && <nav ref={mobileNav} className={`bv-mobile-nav${signedIn ? " bv-mobile-nav--reading" : ""}`} aria-label="Mobile navigation">
    {[...(signedIn ? [["/home", "Home", House, home]] : []), ["/browse", "Discover", Search, discover], ["/my-books", "My Books", BookOpen, library], ...(signedIn ? [["/clubs", NAV_CLUBS, Users, clubs]] : []), ["/profile", "You", YouIcon, account]].map(([to, label, Icon, active]) => <Link key={to} to={to} className={active ? "bv-active" : ""} aria-current={active ? "page" : undefined} {...warmProps(to)}><Icon aria-hidden="true" /><span>{label}</span>{to === "/clubs" && newMark}</Link>)}
    <i className="bv-nav-probe" aria-hidden="true" />
  </nav>}</>;
}

function LandingRoute() {
  const auth = useAuth(), library = useUserBooks();
  // A guest sees the public books at once while the account check runs. A reader who was signed in last time is about to
  // be sent Home, so they keep the short opening screen instead of seeing the guest page flash first.
  const [wasSignedIn] = useState(likelySignedIn);
  const serviceDown = useServiceDown();
  // During an outage the banner above says everything; an endless "Opening Bookvane…" under it would only look broken.
  if (serviceDown || auth.sessionError) return null;
  if ((auth.isLoading && wasSignedIn) || (auth.isAuthenticated && library.loading)) return <section className="bv-container bv-landing-loading" aria-busy="true"><p role="status">Opening Bookvane…</p></section>;
  return library.readingActions ? <Navigate to="/home" replace /> : <LandingPage />;
}

function Footer() {
  return <footer className="bv-footer"><div className="bv-container bv-footer-inner"><Brand footer /><nav className="bv-footer-links" aria-label="Footer"><TextLink to="/switch">Import from Goodreads or StoryGraph</TextLink><TextLink to="/privacy">Privacy</TextLink><a className="bv-text-link" href="mailto:support@bookvane.me">Contact</a></nav></div></footer>;
}

function useServiceDown() {
  const [down, setDown] = useState(isServiceDown);
  useEffect(() => {
    const update = () => setDown(isServiceDown());
    window.addEventListener("bookvane:unavailable", update);
    window.addEventListener("bookvane:available", update);
    return () => { window.removeEventListener("bookvane:unavailable", update); window.removeEventListener("bookvane:available", update); };
  }, []);
  return down;
}

// Shown while the API or its database can't be reached. It checks again every 30 seconds and
// disappears on its own; the account check is retried once Bookvane is back.
function ServiceStatus() {
  const auth = useAuth();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    const back = await checkService();
    setChecking(false);
    if (back && auth.sessionError) auth.retrySession();
  };
  const latestCheck = useRef(check);
  latestCheck.current = check;
  useEffect(() => {
    const recheck = () => latestCheck.current();
    const timer = setInterval(recheck, 30_000);
    window.addEventListener("online", recheck);
    return () => { clearInterval(timer); window.removeEventListener("online", recheck); };
  }, []);
  return <div className="bv-container"><div className="bv-notice bv-notice--error bv-service-notice">
    <p role="status"><strong>Bookvane is having trouble on our end.</strong> Your books and notes are safe. Some pages may not load and saving is paused for now. This message will go away by itself once we’re back.</p>
    <Button variant="secondary" onClick={check} disabled={checking}>{checking ? "Checking…" : "Check again"}</Button>
  </div></div>;
}

function SessionStatus() {
  const auth = useAuth();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!auth.isLoading || auth.sessionError) return undefined;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [auth.isLoading, auth.sessionError]);
  if (auth.sessionError) return <section className="bv-container bv-section" role="alert">
    <h2>We couldn’t check your account.</h2><p className="bv-muted">{auth.sessionError}</p>
    <Button onClick={auth.retrySession}>Try account check again</Button>
  </section>;
  if (!slow || !auth.isLoading) return null;
  return <section className="bv-container bv-section" role="status">
    <p>The server is taking longer than usual.</p>
    <p className="bv-muted">It may be waking up. Keep this page open; you don’t need to switch pages or sign in again.</p>
  </section>;
}

function AccountPrompt() {
  const reader = useReader();
  const location = useLocation();
  const gate = reader.gate;
  const promptOpen = Boolean(gate);
  useEffect(() => { if (promptOpen) trackEvent("save_prompt_shown"); }, [promptOpen]);
  const candidate = safeReturnTo(location.pathname === "/browse" ? location.pathname + location.search : new URLSearchParams(location.search).get("from") || location.state?.browseFrom, "/browse");
  const browseFrom = candidate.split("?")[0] === "/browse" ? candidate : "/browse";
  const query = gate ? new URLSearchParams({
    returnTo: `/book/${gate.book.id}?from=${encodeURIComponent(browseFrom)}`,
    bookId: String(gate.book.id), save: gate.status, src: "saveprompt",
  }).toString() : "";
  return <NativeDialog open={Boolean(gate)} onClose={() => reader.setGate(null)} title="Make room for this book." className="bv-account-prompt">
    {gate && <><div className="bv-medallion"><Bookmark aria-hidden="true" /></div><p className="bv-muted">Create a free account to save books you want and keep track of the ones you own.</p>
      <div className="bv-pending-book"><BookCover book={gate.book} priority /><p><strong>{gate.book.title}</strong>Ready to save as {gate.status === "owned" ? "Owned" : "Want to read"}.</p></div>
      <ActionLink to={`/register?${query}`} onClick={() => reader.setGate(null)}>Create an account</ActionLink><p className="bv-help">Free · private · takes a moment</p><p>Already here? <TextLink to={`/login?${query}`} onClick={() => reader.setGate(null)}>Sign in</TextLink></p>
      <Button variant="quiet" onClick={() => reader.setGate(null)}>Keep browsing</Button></>}
  </NativeDialog>;
}

function RouteEffects() {
  const location = useLocation();
  const first = useRef(true);
  useEffect(() => watchOpening(location.pathname), [location.pathname]);
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    if (!first.current) {
      const heading = document.querySelector("#bv-main h1");
      heading?.setAttribute("tabindex", "-1"); heading?.focus({ preventScroll: true });
    }
    first.current = false;
    const titles = { "/": "Your personal reading home", "/browse": "Discover", "/switch": "Move from Goodreads or StoryGraph to Bookvane", "/home": "Your reading home", "/my-books": "My Books", "/my-books/private": "Add a book", "/preferences": "Favourite genres", "/welcome": "Welcome", "/login": "Sign in", "/register": "Create account", "/settings": "Settings", "/settings/billing": "Billing", "/patron": "What gets built next", "/pricing": "Plans", "/terms": "Terms of Service", "/forgot-password": "Password recovery", "/reset-password": "Reset password", "/profile": "Your profile", "/clubs": "Your clubs", "/admin": "Admin" };
    // A book's own page sets its title (and the rest of its head) from the book once it has loaded.
    if (!location.pathname.startsWith("/book/")) document.title = `${titles[location.pathname] || ({ "/my-data": "Your reading data", "/reading-life": "Your reading life", "/privacy": "Privacy", "/my-books/import": "Bring your library" })[location.pathname] || (location.pathname.startsWith("/clubs/") ? "Club" : location.pathname.startsWith("/c/") ? "Join a club" : location.pathname.startsWith("/my-books/") ? "Your reading" : location.pathname.startsWith("/profile/") ? "Your list" : location.pathname.startsWith("/u/") ? "Reader profile" : "Page not found")} · Bookvane`;
    // One canonical address per page, always on bookvane.me (the Render hostname serves the same pages).
    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) { canonical = document.createElement("link"); canonical.rel = "canonical"; document.head.appendChild(canonical); }
    canonical.href = `https://bookvane.me${location.pathname === "/" ? "/" : location.pathname.replace(/\/+$/, "")}`;
  }, [location.pathname]);
  useEffect(() => {
    function keepFocusVisible(event) {
      if (!window.matchMedia("(max-width: 700px)").matches || !(event.target instanceof HTMLElement)) return;
      // Touch browsers may focus main before activating a book link. Its
      // bottom is the whole catalogue, so scrolling it moves the tap target.
      if (event.target.matches("main")) return;
      const nav = document.querySelector(".bv-mobile-nav");
      if (!nav || !nav.getClientRects().length || nav.contains(event.target) || event.target.closest("dialog")) return;
      const target = event.target.getBoundingClientRect();
      const top = nav.getBoundingClientRect().top;
      if (target.bottom + 12 > top) window.scrollBy({ top: target.bottom - top + 24, behavior: "instant" });
    }
    document.addEventListener("focusin", keepFocusVisible);
    return () => document.removeEventListener("focusin", keepFocusVisible);
  }, []);
  return null;
}

function Shell() {
  // The library's refresh counter is on the root so tests can see a quiet refetch happen; it has no visual effect.
  const { revision: libraryRevision, readingActions } = useUserBooks();
  const serviceDown = useServiceDown();
  const reader = useReader();
  const location = useLocation();
  const auth = useAuth();
  useRefCapture();
  // Home, My Books and Discover are asked for ahead (when idle), so switching tabs paints at once. Signed-in readers only.
  usePagePreload({ enabled: auth.isAuthenticated && !auth.isLoading && readingActions, generation: auth.sessionGeneration, revision: libraryRevision,
    preferencesVersion: reader.preferencesVersion, pathname: location.pathname });
  useEffect(() => {
    const idle = window.requestIdleCallback || (callback => setTimeout(callback, 1500));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const handle = idle(preloadRoutes);
    return () => cancel(handle);
  }, []);
  const notFound = <section className="bv-container"><EmptyState title="This page isn’t on the shelf." action={<ActionLink to="/browse">Discover books <ArrowRight aria-hidden="true" /></ActionLink>}>{auth.isAuthenticated ? "Try discovery or return to your library." : "Try discovery to find your next book."}</EmptyState></section>;
  return <div className={`bv-root${location.pathname === "/" && !auth.isAuthenticated ? " bv-root--landing" : ""}`} data-theme={reader.theme} data-library-revision={libraryRevision}>
    {/* The one Scan books sheet lives inside .bv-root, where its styles apply. */}
    <ScanProvider><a className="bv-skip" href="#bv-main">Skip to content</a><RouteEffects />{location.pathname.startsWith("/c/") ? <header className="bv-club-minimal-header"><div className="bv-container"><Brand /></div></header> : <Header />}
    <main id="bv-main" tabIndex={-1}>{serviceDown ? <ServiceStatus /> : <SessionStatus />}<div className="bv-container"><LibraryWarning /></div>
      <RouteErrorBoundary resetKey={location.key}><Routes>
        <Route path="/" element={<LandingRoute />} /><Route path="/browse" element={<BrowsePage />} /><Route path="/switch" element={<SwitchPage />} /><Route path="/book/:bookId" element={<BookPage />} /><Route path="/l/:token" element={<BorrowerPage key={location.pathname} notFound={notFound} />} /><Route path="/author/:id" element={<AuthorPage key={location.pathname} notFound={notFound} />} />
        <Route path="/login" element={<AuthPage />} /><Route path="/register" element={<AuthPage register />} />
        <Route path="/forgot-password" element={<RecoveryPage key="forgot" />} /><Route path="/reset-password" element={<RecoveryPage key="reset" reset />} />
        <Route path="/my-books" element={<RequireAccount title="My Books"><MyBooksPage /></RequireAccount>} />
        <Route path="/my-books/import" element={<RequireAccount><ReadingGate><Suspense fallback={<p className="bv-container" role="status">Opening your library import…</p>}><LibraryImportPage /></Suspense></ReadingGate></RequireAccount>} />
        <Route path="/home" element={<RequireAccount title="Pick up where you left off."><ReadingGate title="Pick up where you left off."><ReadingHomePage /></ReadingGate></RequireAccount>} />
        <Route path="/reading-life" element={<RequireAccount title="Your reading life"><ReadingGate title="Your reading life"><ReadingLifePage /></ReadingGate></RequireAccount>} />
        <Route path="/my-data" element={<RequireAccount><ReadingGate><ReadingDataPage key={location.pathname} /></ReadingGate></RequireAccount>} />
        <Route path="/privacy" element={<ReadingPrivacyPage />} />
        <Route path="/admin" element={<Suspense fallback={<section className="bv-container" aria-busy="true" />}><AdminPage notFound={notFound} /></Suspense>} />
        <Route path="/admin/blocks" element={<Suspense fallback={<section className="bv-container" aria-busy="true" />}><BlocksGalleryPage notFound={notFound} /></Suspense>} />
        <Route path="/admin/blocks/shapes" element={<Suspense fallback={<section className="bv-container" aria-busy="true" />}><ShapesPage notFound={notFound} /></Suspense>} />
        <Route path="/my-books/private" element={<RequireAccount><ReadingGate><PrivateBookPage key={`${auth.sessionGeneration}:${location.key}`} /></ReadingGate></RequireAccount>} />
        <Route path="/my-books/start/:bookId" element={<RequireAccount><ReadingGate><StartReadingPage key={location.pathname} /></ReadingGate></RequireAccount>} />
        <Route path="/clubs" element={<RequireAccount title="Your clubs"><ClubsListPage /></RequireAccount>} />
        <Route path="/my-books/clubs" element={<Navigate replace to="/clubs" />} />
        <Route path="/clubs/:clubId" element={<RequireAccount><ClubPage key={location.pathname} notFound={notFound} /></RequireAccount>} />
        <Route path="/c/:token" element={<JoinClubPage key={location.pathname} notFound={notFound} />} />
        <Route path="/my-books/:entryId" element={<RequireAccount title="Your reading"><ReadingGate title="Your reading"><ReadingWorkspacePage key={location.pathname} /></ReadingGate></RequireAccount>} />
        <Route path="/welcome" element={<RequireAccount><WelcomePage /></RequireAccount>} />
        <Route path="/preferences" element={<RequireAccount><PreferencesPage /></RequireAccount>} />
        <Route path="/onboarding" element={<Navigate replace to="/preferences" />} /><Route path="/discover" element={<Navigate replace to="/browse" />} /><Route path="/account" element={<Navigate replace to="/settings" />} /><Route path="/settings" element={<RequireAccount><SettingsPage /></RequireAccount>} /><Route path="/settings/billing" element={<RequireAccount><BillingPage /></RequireAccount>} /><Route path="/patron" element={<RequireAccount><PatronIdeasPage /></RequireAccount>} /><Route path="/pricing" element={<PricingPage notFound={notFound} />} /><Route path="/terms" element={<TermsPage notFound={notFound} />} />
        <Route path="/profile" element={<RequireAccount><ProfileHubPage /></RequireAccount>} /><Route path="/profile/lists/:id" element={<RequireAccount><ProfileListPage key={location.pathname} /></RequireAccount>} />
        <Route path="/u/:handle" element={<PublicProfilePage key={location.pathname} notFound={notFound} />} /><Route path="/u/:handle/lists/:id" element={<PublicListPage key={location.pathname} notFound={notFound} />} />
        <Route path="*" element={notFound} />
      </Routes></RouteErrorBoundary>
    </main>{!location.pathname.startsWith("/c/") && !location.pathname.startsWith("/l/") && <Footer />}<AccountPrompt /><ProfilePrompt /><div className={`bv-toast${reader.quietToast ? " bv-toast--quiet" : ""}`} role="status" aria-live="polite" aria-atomic="true">{reader.message}</div>
    </ScanProvider>
  </div>;
}

// Uses the existing Router, AuthProvider and UserBooksProvider supplied by main.
export default function BookvaneApp() { return <ReaderProvider><ProfileProvider><ReadingDraftProvider><LibraryNavigationProvider><Shell /></LibraryNavigationProvider></ReadingDraftProvider></ProfileProvider></ReaderProvider>; }
