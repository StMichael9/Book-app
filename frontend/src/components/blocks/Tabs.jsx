import { useId, useRef, useState } from "react";

// Block 6: pill tabs on paper (soft, the selected one green). A real tablist: arrow keys, Home and End move between tabs and the
// selection follows focus. On the cloth band only the tokens change (tone="band"). Scrolls sideways on phones.
export function Tabs({ label, tabs, value, defaultValue, onChange, tone = "paper", after = null, children }) {
  const [inner, setInner] = useState(defaultValue ?? tabs[0]?.id);
  const selected = value ?? inner;
  const id = useId(), refs = useRef({});
  // With nothing selected (a multi-choice that is not one of the tabs) the first tab is still the keyboard stop.
  const stop = tabs.some(tab => tab.id === selected) ? selected : tabs[0]?.id;
  const pick = tab => { if (value === undefined) setInner(tab); onChange?.(tab); refs.current[tab]?.focus(); };
  const keys = event => {
    const index = tabs.findIndex(tab => tab.id === selected);
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); pick(tabs[next].id);
  };
  return <div className="bvb-tabset">
    <div className={`bvb-tabs${tone === "band" ? " bvb-tabs--band" : ""}`} role="tablist" aria-label={label} onKeyDown={keys}>
      {tabs.map(tab => <button key={tab.id} ref={node => { refs.current[tab.id] = node; }} type="button" role="tab" id={`${id}-${tab.id}`} className="bvb-tab bvb-tap"
        aria-selected={tab.id === selected} aria-controls={`${id}-panel`} tabIndex={tab.id === stop ? 0 : -1} onClick={() => pick(tab.id)}>{tab.label}{tab.count ? <><span className="bv-sr-only"> </span><small>{tab.count}</small></> : null}</button>)}{after}
    </div>
    {children && <div className="bvb-tabpanel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${selected}`} tabIndex={0}>{typeof children === "function" ? children(selected) : children}</div>}
  </div>;
}
