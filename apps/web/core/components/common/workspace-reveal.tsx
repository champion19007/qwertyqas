/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
// oxlint-disable-next-line import/no-unassigned-import -- the intro styles
import "./startup-intro.css";

const EVENT = "qwertyqas:workspace-created";

/**
 * Plays the new-workspace reveal. Call it once the workspace exists, then navigate as usual: the
 * reveal lives at the app root, so the workspace loads underneath and the tile opens into it.
 */
export const playWorkspaceReveal = (name: string) => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: name }));
};

/** Mounted once, in the root layout. */
export function WorkspaceReveal() {
  const [shown, setShown] = useState<{ name: string; id: number } | null>(null);

  useEffect(() => {
    const play = (event: Event) => {
      setShown({ name: String((event as CustomEvent<string>).detail), id: Date.now() });
    };
    window.addEventListener(EVENT, play);
    return () => window.removeEventListener(EVENT, play);
  }, []);

  if (!shown) return null;

  return (
    <div
      key={shown.id}
      className="qq-intro qq-reveal"
      role="status"
      aria-label={`${shown.name} is ready`}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setShown(null);
      }}
    >
      <div className="qq-intro__stage">
        <div className="qq-reveal__tile">{shown.name.trim().charAt(0).toUpperCase() || "F"}</div>
        <div className="qq-intro__name">{shown.name}</div>
        <div className="qq-intro__tagline">Your workspace is ready</div>
      </div>
    </div>
  );
}
