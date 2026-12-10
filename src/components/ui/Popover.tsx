import * as React from "react";

type PopoverProps = {
  /** Content of the trigger button. */
  trigger: React.ReactNode;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  /** Accessible name when the trigger has no text. */
  label?: string;
  triggerClassName?: string;
  className?: string;
  align?: "start" | "end";
  placement?: "down" | "up";
  role?: "dialog" | "menu";
  /** Called after open changes, e.g. to focus the first menu item. */
  onOpenChange?: (open: boolean) => void;
};

/**
 * A button that opens an anchored panel. Closes on outside click, Escape and
 * (for menus) after an item is chosen. Focus returns to the trigger on close.
 */
export function Popover({ trigger, children, label, triggerClassName = "button ghost", className = "", align = "start", placement = "down", role = "dialog", onOpenChange }: PopoverProps) {
  const [open, setOpen] = React.useState(false);
  const anchor = React.useRef<HTMLSpanElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();

  const set = React.useCallback((next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
    if (!next) button.current?.focus();
  }, [onOpenChange]);

  React.useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (anchor.current && !anchor.current.contains(event.target as Node)) { setOpen(false); onOpenChange?.(false); }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); set(false); }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open, set, onOpenChange]);

  const close = () => set(false);
  return (
    <span className="pop-anchor" ref={anchor}>
      <button ref={button} type="button" className={triggerClassName} aria-label={label} aria-haspopup={role === "menu" ? "menu" : "dialog"} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => set(!open)}>
        {trigger}
      </button>
      {open ? (
        <div id={panelId} role={role} className={`popover ${role === "menu" ? "menu" : ""} ${align === "end" ? "align-end" : ""} ${placement === "up" ? "align-up" : ""} ${className}`.trim()}>
          {typeof children === "function" ? children(close) : children}
        </div>
      ) : null}
    </span>
  );
}
