import { ScanBarcode } from "lucide-react";
import { SCAN_LABEL } from "../../ui-v2/findabilityCopy.js";
import { useScan } from "../../ui-v2/scanKit.js";
import { useNarrow } from "../home/homeLogic.js";

// The My Books entry to the Scan books sheet: one row in the page's ⋯ menu. A phone opens the camera; a wider screen opens the same sheet
// with the camera off, where an ISBN is typed (the sheet takes it, as it always has). The row's detail line is the camera's, so only a phone has it.
export default function useScanMenuItem() {
  const phone = useNarrow();
  const { openScan } = useScan();
  return { id: "scan", label: SCAN_LABEL, icon: ScanBarcode, detail: phone ? "Point your camera at the barcodes" : undefined, onSelect: () => openScan(phone ? undefined : { camera: false }) };
}
