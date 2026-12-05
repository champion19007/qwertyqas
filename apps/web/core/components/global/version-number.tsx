/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// assets
import { useTranslation } from "@plane/i18n";
import packageJson from "package.json";

export function PlaneVersionNumber() {
  const { t } = useTranslation();
  return (
    <span>
      {/* Friday is released continuously: the build date says which version this is. */}
      {t("version")}:{" "}
      {process.env.VITE_BUILD_DATE ? `Friday ${process.env.VITE_BUILD_DATE}` : `v${packageJson.version}`}
    </span>
  );
}
