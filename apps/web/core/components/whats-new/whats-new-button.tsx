// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { CHANGELOG, unseenCount } from "./changelog";

const SEEN_KEY = "qq-whats-new:seen";

const readSeen = (): string | null => {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
};

/** Top bar: "What's new", with a dot until the newest release has been opened on this device. */
export function WhatsNewButton() {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const newest = CHANGELOG[0]?.id ?? null;
  const unseen = unseenCount(CHANGELOG, seen);

  useEffect(() => setSeen(readSeen()), []);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && newest) {
      setSeen(newest);
      try {
        localStorage.setItem(SEEN_KEY, newest);
      } catch {
        // Storage refused (private window): the dot comes back next visit.
      }
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label={unseen > 0 ? `What's new, ${unseen} new` : "What's new"}
        onClick={toggle}
        className="relative flex h-[30px] items-center gap-1.5 rounded-lg border border-subtle bg-surface-1 px-2 text-12 font-semibold text-primary hover:bg-layer-1-hover"
      >
        <Sparkles className="size-4 text-tertiary" />
        <span>What&apos;s new</span>
        {unseen > 0 && <span className="size-2 rounded-full bg-accent-primary" aria-hidden="true" />}
      </button>
      {open && (
        <div className="absolute top-9 right-0 z-30 flex max-h-[70vh] w-96 flex-col overflow-hidden rounded-lg border border-subtle bg-surface-1 text-left shadow-raised-200">
          <div className="border-b border-subtle px-4 py-3">
            <p className="text-14 font-bold text-primary">What&apos;s new</p>
            <p className="text-12 text-secondary">Updates to Friday, newest first.</p>
          </div>
          <ol className="flex flex-col gap-4 overflow-y-auto px-4 py-3">
            {CHANGELOG.map((release) => (
              <li key={release.id} className="flex flex-col gap-1.5">
                <p className="text-11 font-semibold tracking-wide text-tertiary uppercase">{release.date}</p>
                <p className="text-13 font-bold text-primary">{release.title}</p>
                <ul className="flex list-disc flex-col gap-1 pl-4 text-13 leading-5 text-secondary">
                  {release.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
