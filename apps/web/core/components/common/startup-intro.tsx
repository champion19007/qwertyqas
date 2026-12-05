/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
// oxlint-disable-next-line import/no-unassigned-import -- the intro styles
import "./startup-intro.css";

/** Set once the full intro has played on this device; cleared on sign-out so it plays again. */
export const INTRO_SEEN_KEY = "qwertyqas:intro-seen";

/** The name, a letter at a time; each letter keeps its place, so its position is its id. */
const LETTERS = [..."Friday"].map((letter, index) => ({ letter, id: `${index}-${letter}`, index }));
const ROAD = "M15 47c11 0 10-15 17-15s7-14 17-14";

type TVariant = "full" | "short" | null;

const pickVariant = (): TVariant => {
  if (typeof window === "undefined") return null;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  try {
    return window.localStorage.getItem(INTRO_SEEN_KEY) ? "short" : "full";
  } catch {
    // Storage blocked (private mode): the short version, so nobody sits through it every time.
    return "short";
  }
};

/**
 * The logo intro over the app while it loads: about 6 s the first time on a device (and after
 * signing out), under 1 s after that. The app keeps loading underneath. All timing is in the CSS.
 */
export function StartupIntro() {
  const [variant] = useState(pickVariant);
  const [gone, setGone] = useState(variant === null);

  useEffect(() => {
    if (variant !== "full") return;
    try {
      window.localStorage.setItem(INTRO_SEEN_KEY, "1");
    } catch {
      // Not remembered: it plays in full again next time, which is harmless.
    }
  }, [variant]);

  if (gone || variant === null) return null;

  return (
    <div
      className="qq-intro"
      data-variant={variant}
      aria-hidden="true"
      // The overlay's own fade-out is the last animation; remove it once that ends.
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setGone(true);
      }}
    >
      <div className="qq-intro__stage">
        <div className="qq-intro__mark">
          <svg viewBox="0 0 64 64">
            <rect className="qq-intro__tile" x="1" y="1" width="62" height="62" rx="14" />
            <path className="qq-intro__road" d={ROAD} pathLength={100} />
            <circle className="qq-intro__start" cx="15" cy="47" r="4.5" />
            <circle className="qq-intro__pulse" cx="49" cy="18" r="6" />
            <circle className="qq-intro__end" cx="49" cy="18" r="6" />
            <circle className="qq-intro__traveler" r="5" style={{ offsetPath: `path("${ROAD}")` }} />
          </svg>
          <div className="qq-intro__sweep" />
        </div>
        {variant === "full" && (
          <>
            <div className="qq-intro__name">
              {LETTERS.map(({ letter, id, index }) => (
                <span key={id} style={{ "--i": index } as CSSProperties}>
                  {letter}
                </span>
              ))}
            </div>
            <div className="qq-intro__tagline">Projects, work items and docs</div>
          </>
        )}
      </div>
    </div>
  );
}
