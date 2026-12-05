/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
import type { ISvgIcons } from "../type";

export function PlaneLogo({ width = "48", height = "48", className, color = "currentColor", ...props }: ISvgIcons) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="8 10 48 44"
      fill={color}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Friday"
      {...props}
    >
      {/* Friday's "road to done" mark, matching the app icon (public/qwertyqas-icon.svg) without its tile. */}
      <path d="M15 47c11 0 10-15 17-15s7-14 17-14" fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" />
      <circle cx="15" cy="47" r="4.5" opacity="0.55" />
      <circle cx="49" cy="18" r="6" />
    </svg>
  );
}
