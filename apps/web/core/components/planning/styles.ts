import { isAxiosError } from "axios";

// Shared by the planning pages (goals and ideas, costs, portfolio). Sizes follow the rest of
// the app: 36px fields with 8px corners, 30px bold buttons, bold underline tabs.
export const planningInput =
  "min-h-9 w-full rounded-lg border border-subtle bg-layer-1 px-2.5 py-1 text-13 text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong";
export const planningButton =
  "min-h-[30px] rounded-md border border-subtle bg-surface-1 px-3 py-1 text-13 font-semibold text-primary hover:bg-layer-1-hover aria-pressed:border-accent-strong aria-pressed:bg-layer-2 aria-pressed:font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong disabled:cursor-not-allowed disabled:opacity-50";

export const planningPrimaryButton =
  "min-h-[30px] rounded-md border border-accent-strong bg-accent-primary px-3 py-1 text-13 font-semibold text-on-color hover:bg-accent-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong disabled:cursor-not-allowed disabled:opacity-50";

export const planningTab =
  "min-h-8 border-b-2 border-transparent px-1 py-2 text-13 font-semibold text-secondary hover:text-primary aria-pressed:border-accent-strong aria-pressed:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong disabled:opacity-50";

function collectMessages(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object" || depth > 5) return [];
  return Object.values(value).flatMap((nested) => collectMessages(nested, depth + 1));
}

export function planningError(error: unknown): string {
  if (isAxiosError(error)) {
    const data: unknown = error.response?.data;
    if (data && typeof data === "object") {
      const messages = collectMessages(data);
      if (messages.length) return messages.join(" ");
    }
  }
  return "Could not save this change. Check your connection and try again.";
}

export const goalStatuses = {
  planned: "Planned",
  active: "Active",
  achieved: "Achieved",
  archived: "Archived",
} as const;
export const ideaStatuses = {
  inbox: "Inbox",
  exploring: "Exploring",
  accepted: "Accepted",
  archived: "Archived",
} as const;
