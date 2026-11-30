"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { JumpTarget } from "@/lib/console/jump";
import { commandMatches, PAGE_COMMANDS, type Command } from "@/lib/ui/commands";

/** How long typing must pause before the bar asks the server: one request per word, not per key. */
const QUERY_DELAY_MS = 150;

/**
 * The command bar: ⌘K (Ctrl+K) or the sidebar's search button opens it; it jumps to a page, or to a
 * host, case or hunt found by name. Arrows move, Enter goes, Escape closes.
 */
export function CommandBar() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-sm text-fg-subtle transition-colors hover:border-line-strong hover:text-fg-muted"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
          <path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.5 10.5 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span className="flex-1 text-left">Search or jump to…</span>
        <kbd className="rounded border border-line px-1 font-sans text-2xs">⌘K</kbd>
      </button>
      {open && <CommandDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** The hosts, cases and hunts the server finds for what was typed, asked once typing pauses. */
function useJumpTargets(text: string): JumpTarget[] {
  const [found, setFound] = useState<JumpTarget[]>([]);
  useEffect(() => {
    if (!text.trim()) {
      setFound([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/console/jump?q=${encodeURIComponent(text)}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : { targets: [] }))
        .then((body: { targets?: JumpTarget[] }) => setFound(body.targets ?? []))
        // An aborted or failed lookup leaves the page commands, which need no server.
        .catch(() => undefined);
    }, QUERY_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);
  return found;
}

function CommandDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const found = useJumpTargets(text);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  const items: Command[] = useMemo(
    () => [...PAGE_COMMANDS.filter((command) => commandMatches(command, text)), ...found.map((target) => ({ ...target, group: target.kind }))],
    [text, found]
  );
  useEffect(() => setActive(0), [items.length]);

  const go = useCallback(
    (command: Command | undefined) => {
      if (!command) return;
      onClose();
      router.push(command.href);
    },
    [onClose, router]
  );

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowDown") setActive((i) => Math.min(i + 1, items.length - 1));
    else if (event.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
    else if (event.key === "Enter") go(items[active]);
    else return;
    event.preventDefault();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-canvas/70 px-4 pt-[12vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search or jump to"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <input
          ref={input}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Search hosts, cases, hunts, or go to a page…"
          aria-label="Search"
          className="w-full border-b border-line bg-transparent px-4 py-3.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
        />
        <ResultList items={items} active={active} text={text} onHover={setActive} onChoose={go} />
      </div>
    </div>
  );
}

function ResultList({
  items,
  active,
  text,
  onHover,
  onChoose,
}: {
  items: Command[];
  active: number;
  text: string;
  onHover: (index: number) => void;
  onChoose: (command: Command) => void;
}) {
  return (
    <ul role="listbox" aria-label="Results" className="max-h-[50vh] overflow-y-auto p-1.5">
      {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-subtle">Nothing matches “{text}”.</li>}
      {items.map((item, index) => (
        <li
          key={`${item.group}-${item.href}`}
          role="option"
          aria-selected={index === active}
          onMouseEnter={() => onHover(index)}
          onClick={() => onChoose(item)}
          className={`flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2 text-sm ${index === active ? "bg-raised text-fg" : "text-fg-muted"}`}
        >
          <span className="min-w-0 truncate">{item.label}</span>
          <span className="shrink-0 text-2xs uppercase tracking-wider text-fg-subtle">{item.detail}</span>
        </li>
      ))}
    </ul>
  );
}
