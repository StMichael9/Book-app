import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check } from "lucide-react";
import { Button, ChipChoiceGroup } from "../blocks/index.js";
import { useAuth } from "../../hooks/AuthContext.jsx";
import { useProfile } from "../profile/profileState.js";
import { plansLive } from "./plansLive.js";
import { getPrices } from "../../api/billing.js";
import PatronSheet from "./PatronSheet.jsx";
import { money } from "./billingCopy.js";
import * as T from "./pricingCopy.js";
import "../../styles/ui-v2/billing.css";

// The Plans page (approved by Michael, 16 Dec). Before go-live only admins see it (plansLive.js).

const Perks = ({ items }) => <ul className="bvb-bill-perks">{items.map(item => <li key={item}><Check aria-hidden="true" />{item}</li>)}</ul>;

function Price({ prices, yearly }) {
  if (!prices) return <p className="bvb-plan-price" aria-busy="true">&nbsp;</p>;
  const save = prices.month * 12 - prices.year;
  return yearly
    ? <><p className="bvb-plan-price">{money(prices.year)} <small>{T.yearlyUnit}</small></p><p className="bvb-plan-unit">{T.saveOnMonthly(save)}</p></>
    : <><p className="bvb-plan-price">{money(prices.month)} <small>{T.monthlyUnit}</small></p><p className="bvb-plan-unit">{T.orYearly(prices.year, save)}</p></>;
}

function Card({ title, featured = false, children }) {
  return <section className={`bvb-plan-card${featured ? " is-featured" : ""}`} aria-label={title}><h3>{title}</h3>{children}</section>;
}

export default function PricingPage({ notFound = null }) {
  const account = useProfile(), profile = account?.profile, auth = useAuth(), navigate = useNavigate();
  const [data, setData] = useState(null), [yearly, setYearly] = useState(false), [patron, setPatron] = useState(false);
  const live = plansLive(profile);
  useEffect(() => { if (!live) return undefined; let on = true; getPrices().then(body => { if (on) setData(body); }, () => {}); return () => { on = false; }; }, [live]);
  if (!live) return account?.loading ? null : notFound;
  const prices = data?.prices;
  const toClubs = () => navigate(auth.isAuthenticated ? "/clubs" : "/register?next=/clubs");
  return <section className="bv-container"><div className="bvb-plans">
    <h1 className="bvb-plans-title">{T.PLANS}</h1>
    <p className="bvb-plans-intro">{T.PLANS_INTRO}</p>
    <div className="bvb-plans-sec"><h2>{T.FOR_CLUBS}</h2>
      <ChipChoiceGroup label="Billing period" name="plans-period" value={yearly ? "year" : "month"} onChange={value => setYearly(value === "year")}
        options={[{ value: "month", label: T.MONTHLY }, { value: "year", label: T.YEARLY }]} /></div>
    <div className="bvb-plan-cards is-three">
      <Card title={T.FREE_CLUB}><p className="bvb-plan-price">$0</p><Perks items={T.FREE_CLUB_PERKS} /><Button kind="secondary" onClick={toClubs}>{T.START_A_CLUB}</Button></Card>
      <Card title="Club Plus" featured><Price prices={prices?.club_plus} yearly={yearly} /><Perks items={T.PLUS_PAGE_PERKS} /><Button kind="primary" onClick={toClubs}>{T.TRY_FREE}</Button></Card>
      <Card title="Club Large"><Price prices={prices?.club_large} yearly={yearly} /><Perks items={T.LARGE_PAGE_PERKS} /><Button kind="secondary" onClick={toClubs}>{T.TRY_FREE}</Button></Card>
    </div>
    <div className="bvb-plans-sec"><h2>{T.FOR_READERS}</h2></div>
    <div className="bvb-plan-cards is-two">
      <Card title={T.FREE_READER}><p className="bvb-plan-price">$0</p><p className="bvb-plan-unit">{T.FOREVER}</p><Perks items={T.READER_PERKS} /></Card>
      <Card title="Patron"><Price prices={prices?.patron} yearly={yearly} /><Perks items={T.PATRON_PAGE_PERKS} />
        <Button kind="secondary" onClick={() => (auth.isAuthenticated ? setPatron(true) : navigate("/register?next=/pricing"))}>{T.BECOME_PATRON}</Button></Card>
    </div>
    {data?.founding && <div className="bvb-plans-found"><h3>{T.FOUNDING_OFFERS}</h3><p>{T.foundingClubs(data.founding.club_plus_year)}</p><p>{T.foundingPatrons(data.founding.patron_month)}</p></div>}
    <div className="bvb-plans-sec"><h2>{T.OUR_PROMISES}</h2></div>
    <ul className="bvb-plans-promises">{T.PROMISES.map(item => <li key={item}>{item}</li>)}</ul>
    <div className="bvb-plans-small"><p>{T.SMALL_RENEW}</p><p>{T.SMALL_US}</p>
      <p>See the <Link to="/terms">{T.TERMS_OF_SERVICE}</Link> and the <Link to="/privacy">{T.PRIVACY_POLICY}</Link>.</p></div>
    {patron && <PatronSheet onClose={() => setPatron(false)} />}
  </div></section>;
}
