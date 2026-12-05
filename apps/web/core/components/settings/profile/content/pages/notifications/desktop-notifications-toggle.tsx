/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { ToggleSwitch } from "@plane/ui";
import { SettingsControlItem } from "@/components/settings/control-item";
import { desktopNotificationsEnabled, setDesktopNotifications } from "@/edge/desktop-notifications";

/** Pop-up notifications from the browser while Qwertyqas is open in a background tab (this device). */
export function DesktopNotificationsToggle() {
  const [on, setOn] = useState(desktopNotificationsEnabled);

  const change = async (wanted: boolean) => {
    const result = await setDesktopNotifications(wanted);
    setOn(result);
    if (wanted && !result) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Notifications are blocked",
        message: "Allow notifications for this site in your browser's settings, then try again.",
      });
    }
  };

  return (
    <SettingsControlItem
      title="Desktop notifications"
      description="Show a pop-up for new notifications while Friday is open in another tab. Set on each device."
      control={<ToggleSwitch value={on} onChange={(value) => void change(value)} size="sm" />}
    />
  );
}
