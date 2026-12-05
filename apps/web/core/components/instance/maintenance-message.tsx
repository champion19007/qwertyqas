/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export function MaintenanceMessage() {
  return (
    <>
      <div className="flex flex-col gap-2.5">
        <h1 className="text-left text-18 font-semibold text-primary">Friday can&apos;t connect to its server</h1>
        <span className="text-left text-14 font-medium text-secondary">
          The server may be starting or temporarily unavailable. Wait a moment, then retry the connection.
        </span>
      </div>
      <div className="mt-1 flex items-center justify-start gap-6">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="text-sm min-h-11 rounded border border-[color:var(--txt-tertiary)] px-4 py-2 text-primary hover:bg-layer-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong"
        >
          Retry connection
        </button>
      </div>
    </>
  );
}
