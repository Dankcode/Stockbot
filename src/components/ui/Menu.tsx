import * as React from "react";
import { Link } from "react-router-dom";
import { Popover } from "./Popover";

export type MenuEntry =
  | { kind?: "item"; label: string; onSelect?: () => void; to?: string; href?: string; download?: boolean; icon?: React.ReactNode; hint?: string; danger?: boolean; active?: boolean; disabled?: boolean }
  | { kind: "separator" };

/** A dropdown menu: arrow keys move, Enter chooses, Escape closes. */
export function Menu({ trigger, items, label, triggerClassName, align = "start", placement = "down" }: {
  trigger: React.ReactNode;
  items: MenuEntry[];
  label?: string;
  triggerClassName?: string;
  align?: "start" | "end";
  placement?: "down" | "up";
}) {
  const list = React.useRef<HTMLDivElement>(null);
  const focusAt = (index: number) => {
    const nodes = Array.from(list.current?.querySelectorAll<HTMLElement>(".menu-item:not([disabled])") ?? []);
    if (nodes.length) nodes[(index + nodes.length) % nodes.length].focus();
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const nodes = Array.from(list.current?.querySelectorAll<HTMLElement>(".menu-item:not([disabled])") ?? []);
    const current = nodes.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") { event.preventDefault(); focusAt(current + 1); }
    if (event.key === "ArrowUp") { event.preventDefault(); focusAt(current - 1); }
    if (event.key === "Home") { event.preventDefault(); focusAt(0); }
    if (event.key === "End") { event.preventDefault(); focusAt(nodes.length - 1); }
  };
  return (
    <Popover trigger={trigger} label={label} triggerClassName={triggerClassName} align={align} placement={placement} role="menu" onOpenChange={(open) => { if (open) window.requestAnimationFrame(() => focusAt(0)); }}>
      {(close) => (
        <div ref={list} onKeyDown={onKeyDown}>
          {items.map((entry, index) => {
            if (entry.kind === "separator") return <div key={`sep-${index}`} className="menu-sep" role="separator" />;
            const className = `menu-item${entry.danger ? " danger" : ""}${entry.active ? " active" : ""}`;
            const content = <>{entry.icon}{entry.label}{entry.hint ? <span className="menu-hint">{entry.hint}</span> : null}</>;
            if (entry.to) return <Link key={entry.label} role="menuitem" className={className} to={entry.to} onClick={close}>{content}</Link>;
            if (entry.href) return <a key={entry.label} role="menuitem" className={className} href={entry.href} download={entry.download} onClick={close}>{content}</a>;
            return <button key={entry.label} role="menuitem" type="button" className={className} disabled={entry.disabled} onClick={() => { close(); entry.onSelect?.(); }}>{content}</button>;
          })}
        </div>
      )}
    </Popover>
  );
}
