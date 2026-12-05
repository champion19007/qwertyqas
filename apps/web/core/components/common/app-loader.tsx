/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
import { RoadSpinner } from "./logo-spinner";

export function AppLoader() {
  return (
    <div className="relative flex h-screen w-full items-center justify-center gap-3 bg-canvas" role="status">
      <RoadSpinner />
      <span>Loading Friday…</span>
    </div>
  );
}
