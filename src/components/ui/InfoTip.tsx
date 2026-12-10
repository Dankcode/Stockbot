import { Info } from "lucide-react";
import type * as React from "react";
import { Popover } from "./Popover";

/** An ⓘ that opens the explanation the page no longer prints. Opens on click/tap, not hover, so it works on touch. */
export function InfoTip({ children, label = "More information", align = "start" }: { children: React.ReactNode; label?: string; align?: "start" | "end" }) {
  return (
    <Popover trigger={<Info size={14} aria-hidden="true" />} label={label} triggerClassName="icon-button info-tip" className="tip" align={align}>
      {children}
    </Popover>
  );
}
