/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// oxlint-disable-next-line import/no-unassigned-import -- the road animation
import "./startup-intro.css";

/** Friday's road mark with the road drawing itself on a loop; still when motion is reduced. */
export function RoadSpinner({ className = "size-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="8 10 48 44" aria-hidden="true">
      <path className="qq-road-spin" d="M15 47c11 0 10-15 17-15s7-14 17-14" pathLength={100} />
      <circle cx="15" cy="47" r="4.5" fill="currentColor" opacity="0.55" />
      <circle cx="49" cy="18" r="6" fill="currentColor" />
    </svg>
  );
}

export function LogoSpinner() {
  return (
    <div className="flex items-center justify-center gap-3 text-primary" role="status">
      <RoadSpinner />
      <span className="text-sm">Loading Friday…</span>
    </div>
  );
}
