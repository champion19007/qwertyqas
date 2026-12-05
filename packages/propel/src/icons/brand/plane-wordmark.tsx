/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
import type { ISvgIcons } from "../type";

export function PlaneWordmark({
  width = "270",
  height = "52",
  className,
  color = "currentColor",
  ...props
}: ISvgIcons) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 270 52"
      fill={color}
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Friday"
      {...props}
    >
      <text x="2" y="39" fontFamily="Inter, Arial, sans-serif" fontSize="42" fontWeight="600" letterSpacing="-1.5">
        Friday
      </text>
    </svg>
  );
}
