/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
export function LogoSpinner() {
  return (
    <div className="flex items-center justify-center gap-3 text-primary" role="status">
      <span
        className="size-5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span className="text-sm">Loading Friday…</span>
    </div>
  );
}
