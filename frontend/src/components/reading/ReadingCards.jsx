import { useEffect, useState } from "react";
import "../../styles/ui-v2/reading-home.css";

export function SlowReadingNotice({ loading }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return undefined;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [loading]);
  return loading && slow ? <p className="bv-notice" role="status">This is taking longer than usual. Your saved books haven’t changed. You can keep this page open or return to it later.</p> : null;
}
