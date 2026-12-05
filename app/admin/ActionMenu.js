"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

// A "⋯" button that opens a short list of row actions (v1.10.2).
// items: [{ label, onSelect, danger?, disabled?, hint? }]. Falsy items are skipped,
// and a { divider: true } item draws a line (used before destructive actions).
// The list is fixed-positioned so tables that scroll sideways don't clip it.
export default function ActionMenu({ label, items, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const list = items.filter(Boolean);

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) btnRef.current?.focus({ preventScroll: true });
  }

  // Place the list under the button, right-aligned; above it when there's no room below.
  // Returns false when the button has left the screen.
  function place() {
    if (!btnRef.current || !menuRef.current) return true;
    const r = btnRef.current.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return false;
    const h = menuRef.current.offsetHeight;
    const right = Math.max(8, window.innerWidth - r.right);
    const below = r.bottom + 6 + h <= window.innerHeight - 8;
    setPos(below ? { top: r.bottom + 6, right } : { bottom: window.innerHeight - r.top + 6, right });
    return true;
  }

  useLayoutEffect(() => {
    if (!open) return;
    place();
    menuRef.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target) && !btnRef.current?.contains(e.target)) close(false);
    };
    // Follow the button when the page scrolls or the phone's address bar resizes the
    // window; close only once the button is off screen.
    let frame = 0;
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!place()) close(false); });
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function onMenuKey(e) {
    const els = [...menuRef.current.querySelectorAll('[role="menuitem"]:not([disabled])')];
    const i = els.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") close(false);
    else if (e.key === "ArrowDown") { e.preventDefault(); els[(i + 1) % els.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); els[(i - 1 + els.length) % els.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); els[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); els[els.length - 1]?.focus(); }
  }

  if (list.length === 0) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`menu-btn ${open ? "open" : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          className="action-menu"
          style={pos ? { position: "fixed", ...pos } : { position: "fixed", visibility: "hidden", top: 0, right: 0 }}
          onKeyDown={onMenuKey}
        >
          {list.map((it, i) =>
            it.divider ? (
              <div key={`d${i}`} role="separator" className="menu-divider" />
            ) : (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                className={`menu-item ${it.danger ? "danger" : ""}`}
                disabled={it.disabled}
                title={it.disabled && it.hint ? it.hint : undefined}
                onClick={() => { close(); it.onSelect(); }}
              >
                {it.label}
                {it.hint && <span className="menu-hint">{it.hint}</span>}
              </button>
            )
          )}
        </div>
      )}
    </>
  );
}
