import { useId } from "react";
import { AlertCircle } from "lucide-react";

// Block 7: a label above an input (a pill, 48 tall) or a textarea (the surface radius), one helper line below with an optional counter
// on the right (`select`: a dropdown, whose options are its children). An error replaces the helper with a danger line (with the icon), linked by aria-describedby.
export function TextField({ label, helper, error, counter, multiline = false, select = false, labelHidden = false, prefix, id, className = "", ...props }) {
  const auto = useId(), fieldId = id || auto, helperId = `${fieldId}-help`, errorId = `${fieldId}-error`;
  const Control = select ? "select" : multiline ? "textarea" : "input";
  const describedBy = error ? errorId : helper ? helperId : undefined;
  return <div className={`bvb-field ${className}`} {...(error ? { "data-invalid": "" } : {})}>
    <label className={`bvb-field-label${labelHidden ? " bv-sr-only" : ""}`} htmlFor={fieldId}>{label}</label>
    {prefix
      ? <div className="bvb-field-affix"><span className="bvb-field-prefix" aria-hidden="true">{prefix}</span><Control id={fieldId} className="bvb-field-control" aria-invalid={error ? "true" : undefined} aria-describedby={describedBy} {...props} /></div>
      : <Control id={fieldId} className="bvb-field-control" aria-invalid={error ? "true" : undefined} aria-describedby={describedBy} {...props} />}
    {error ? <p className="bvb-field-error" id={errorId}><AlertCircle aria-hidden="true" />{error}</p>
      : (helper || counter) && <p className="bvb-field-foot"><span id={helperId}>{helper}</span>{counter && <span className="bvb-field-counter">{counter.value}/{counter.max}</span>}</p>}
  </div>;
}
