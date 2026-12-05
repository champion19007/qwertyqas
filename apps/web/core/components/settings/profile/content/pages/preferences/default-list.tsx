/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { CustomSelect, ToggleSwitch } from "@plane/ui";
// components
import { ThemeSwitcher } from "@/components/appearance";
import { SettingsControlItem } from "@/components/settings/control-item";
import { preferences, savePreferences, type TPreferences } from "@/edge/preferences";

const CHOICES: {
  [K in "fontSize" | "homeView" | "openItemsIn"]: {
    title: string;
    description: string;
    options: Record<TPreferences[K], string>;
  };
} = {
  fontSize: {
    title: "Interface size",
    description: "Make text and spacing smaller to see more, or larger to read more easily.",
    options: { small: "Small", default: "Default", large: "Large" },
  },
  homeView: {
    title: "Default home view",
    description: "Where a workspace opens when you start Friday.",
    options: { home: "Home", "your-work": "Your work", inbox: "Inbox" },
  },
  openItemsIn: {
    title: "Open work items in",
    description: "A side peek keeps the list in view; a full page gives the work item the whole screen.",
    options: { peek: "Side peek", page: "Full page" },
  },
};

const TOGGLES: {
  key: "pointerCursors" | "reduceMotion" | "assignSelfOnCreate" | "fadeStaleCards";
  title: string;
  description: string;
}[] = [
  {
    key: "pointerCursors",
    title: "Pointer cursors",
    description: "Show a hand cursor over buttons and other clickable things.",
  },
  { key: "reduceMotion", title: "Reduce motion", description: "Turn off animations and transitions." },
  {
    key: "assignSelfOnCreate",
    title: "Assign to me",
    description: "New work items you create start with you as the assignee. You can still change it before saving.",
  },
  {
    key: "fadeStaleCards",
    title: "Fade stale cards",
    description:
      "Started work items with no update for a week or more fade on boards and lists, more the longer they wait.",
  },
];

export const ProfileSettingsDefaultPreferencesList = observer(function ProfileSettingsDefaultPreferencesList() {
  const [value, setValue] = useState(preferences);

  const change = async (next: Partial<TPreferences>) => {
    setValue({ ...value, ...next });
    try {
      await savePreferences(next);
    } catch {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Saved on this device only",
        message: "Your other devices will not get this change. Please try again.",
      });
    }
  };

  return (
    <div className="flex flex-col gap-y-1">
      <ThemeSwitcher
        option={{
          id: "theme",
          title: "theme",
          description: "select_or_customize_your_interface_color_scheme",
        }}
      />
      {(Object.keys(CHOICES) as (keyof typeof CHOICES)[]).map((key) => {
        const choice = CHOICES[key];
        const options = choice.options as Record<string, string>;
        return (
          <SettingsControlItem
            key={key}
            title={choice.title}
            description={choice.description}
            control={
              <CustomSelect
                value={value[key]}
                label={options[value[key]]}
                onChange={(selected: string) => void change({ [key]: selected } as Partial<TPreferences>)}
                buttonClassName="border border-subtle"
                input
              >
                {Object.entries(options).map(([option, label]) => (
                  <CustomSelect.Option key={option} value={option}>
                    {label}
                  </CustomSelect.Option>
                ))}
              </CustomSelect>
            }
          />
        );
      })}
      {TOGGLES.map((toggle) => (
        <SettingsControlItem
          key={toggle.key}
          title={toggle.title}
          description={toggle.description}
          control={
            <ToggleSwitch value={value[toggle.key]} onChange={(on) => void change({ [toggle.key]: on })} size="sm" />
          }
        />
      ))}
    </div>
  );
});
