// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export type TChecklistOption = { id: string; name: string; color?: string };

/** A Shortcut-style filter: a label over an "All" button that opens a checklist. Nothing chosen means all. */
export function ChecklistFilter({
  label,
  icon,
  options,
  selected,
  onChange,
}: {
  label: string;
  icon?: ReactNode;
  options: TChecklistOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const summary =
    selected.length === 0
      ? "All"
      : selected.length === 1
        ? (options.find((option) => option.id === selected[0])?.name ?? "1")
        : `${selected.length} chosen`;
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-12 text-secondary">{label}</span>
      <details className="relative">
        <summary
          aria-label={`${label}: ${summary}`}
          className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md border border-subtle bg-surface-1 px-2.5 text-13 font-medium text-primary hover:bg-layer-1-hover"
        >
          {icon && <span className="text-tertiary">{icon}</span>}
          <span className="max-w-[120px] truncate">{summary}</span>
          <ChevronDown className="size-3.5 text-tertiary" />
        </summary>
        <div className="absolute left-0 z-30 mt-1 max-h-72 w-60 overflow-y-auto rounded-lg border border-subtle bg-surface-1 p-1.5 shadow-raised-200">
          {options.length === 0 && <p className="px-2 py-1.5 text-12 text-tertiary">Nothing to choose yet.</p>}
          {options.map((option) => (
            <label
              key={option.id}
              className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 text-13 text-primary hover:bg-layer-1-hover"
            >
              <input type="checkbox" checked={selected.includes(option.id)} onChange={() => toggle(option.id)} />
              {option.color && <span className="size-2 rounded-full" style={{ backgroundColor: option.color }} />}
              <span className="truncate">{option.name}</span>
            </label>
          ))}
          {selected.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="mt-1 w-full rounded-sm px-2 py-1 text-left text-12 text-accent-primary hover:bg-layer-1-hover"
            >
              Clear
            </button>
          )}
        </div>
      </details>
    </div>
  );
}
