import type * as React from "react";

/** A labelled group with no box: an optional small label, optional actions on the right, then content. */
export function Section({ label, actions, children, className = "", id, ariaLabel }: {
  label?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
  ariaLabel?: string;
}) {
  return (
    <section className={`section ${className}`.trim()} id={id} aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}>
      {label || actions ? (
        <header className="section-head">
          {label ? <h2 className="section-label">{label}</h2> : <span />}
          {actions ? <div className="section-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** A closed-by-default disclosure for secondary detail. */
export function Disclosure({ summary, children, open, className = "" }: { summary: React.ReactNode; children: React.ReactNode; open?: boolean; className?: string }) {
  return (
    <details className={`disclosure ${className}`.trim()} open={open}>
      <summary>{summary}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}
