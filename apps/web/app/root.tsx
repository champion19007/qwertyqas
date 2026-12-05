/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import Script from "next/script";
import { Links, Meta, Outlet, Scripts, useLocation } from "react-router";
import type { LinksFunction } from "react-router";
import { ThemeProvider } from "next-themes";
// plane imports
import { SITE_DESCRIPTION, SITE_NAME } from "@plane/constants";
import { cn } from "@plane/utils";
// types
// assets
import brandIcon from "@/app/assets/qwertyqas-icon.svg?url";
import globalStyles from "@/styles/globals.css?url";
import type { Route } from "./+types/root";
import { AppLoader } from "@/components/common/app-loader";
import { StartupIntro } from "@/components/common/startup-intro";
import { WorkspaceReveal } from "@/components/common/workspace-reveal";
// lib
import { isStaleAssetError, recoverFromStaleAsset } from "@/lib/stale-asset-error";
// local
import { CustomErrorComponent } from "./error";
import { AppProvider } from "./provider";
// fonts
// oxlint-disable-next-line import/no-unassigned-import -- side-effect font/style registration
import "@fontsource-variable/inter";
import interVariableWoff2 from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
// oxlint-disable-next-line import/no-unassigned-import -- side-effect font/style registration
import "@fontsource/material-symbols-rounded";
// oxlint-disable-next-line import/no-unassigned-import -- side-effect font/style registration
import "@fontsource/ibm-plex-mono";

const APP_TITLE = "Friday · Project management that stays out of your way";

export const links: LinksFunction = () => [
  { rel: "icon", type: "image/svg+xml", href: brandIcon },
  { rel: "manifest", href: "/manifest.json" },
  // iPhones ignore SVG icons: this PNG is what "Add to Home Screen" shows.
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
  { rel: "stylesheet", href: globalStyles },
  {
    rel: "preload",
    href: interVariableWoff2,
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
  },
];

/**
 * Right after a deploy, a page can arrive referring to the previous build's scripts. Those are gone,
 * the server answers with the app's HTML, the browser refuses it as a script, and none of the app's
 * code (including its own stale-asset reload) ever runs: the page stays on "Loading". This plain
 * inline script reloads once instead, sharing the 30-second guard key of lib/stale-asset-error.ts.
 */
const STALE_SCRIPT_RECOVERY = `addEventListener("error", function (event) {
  var target = event.target;
  var url = target && (target.src || target.href);
  if (!url || url.indexOf("/assets/") === -1) return;
  try {
    var last = Number(sessionStorage.getItem("__plane_chunk_reload"));
    if (last && Date.now() - last < 30000) return;
    sessionStorage.setItem("__plane_chunk_reload", String(Date.now()));
  } catch (error) {
    return;
  }
  location.reload();
}, true);`;

export function Layout({ children }: { children: ReactNode }) {
  const isSessionRecorderEnabled = parseInt(process.env.VITE_ENABLE_SESSION_RECORDER || "0");

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {/* viewport-fit=cover lets the phone tab bar pad itself for the home indicator (safe-area insets). */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0b1220" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
        {/* Meta info for PWA */}
        <meta name="application-name" content="Friday" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content={SITE_NAME} />
        <meta name="format-detection" content="telephone=no" />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* Before any module loads: see STALE_SCRIPT_RECOVERY. */}
        <script dangerouslySetInnerHTML={{ __html: STALE_SCRIPT_RECOVERY }} />
        <Meta />
        <Links />
      </head>
      <body suppressHydrationWarning>
        <div id="context-menu-portal" />
        <div id="editor-portal" />
        <ThemeProvider themes={["light", "dark", "light-contrast", "dark-contrast", "custom"]} defaultTheme="system">
          {children}
        </ThemeProvider>
        <Scripts />
        {!!isSessionRecorderEnabled && process.env.VITE_SESSION_RECORDER_KEY && (
          <Script id="clarity-tracking">
            {`(function(c,l,a,r,i,t,y){
              c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
              t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
              y=l.getElementsByTagName(r)[0];if(y){y.parentNode.insertBefore(t,y);}
          })(window, document, "clarity", "script", "${process.env.VITE_SESSION_RECORDER_KEY}");`}
          </Script>
        )}
      </body>
    </html>
  );
}

export const meta: Route.MetaFunction = () => [
  { title: APP_TITLE },
  { name: "description", content: SITE_DESCRIPTION },
  { property: "og:title", content: APP_TITLE },
  {
    property: "og:description",
    content: "Open-source project management tool to manage work items, cycles, and product roadmaps easily",
  },
  { property: "og:url", content: process.env.VITE_WEB_BASE_URL || "/" },
  { property: "og:image", content: brandIcon },
  { property: "og:image:alt", content: "Friday - Modern project management" },
  {
    name: "keywords",
    content:
      "software development, plan, ship, software, accelerate, code management, release management, project management, work item tracking, agile, scrum, kanban, collaboration",
  },
  { name: "twitter:card", content: "summary_large_image" },
  { name: "twitter:image", content: brandIcon },
  { name: "twitter:image:alt", content: "Friday - Modern project management" },
];

/** A soft cross-fade of the page when the route changes. Opacity only: a transform on <main> would
    move anything fixed-position inside it for the length of the fade. */
const usePageFade = () => {
  const ref = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    ref.current?.animate([{ opacity: 0.55 }, { opacity: 1 }], {
      duration: 240,
      easing: "cubic-bezier(0.32, 0.72, 0, 1)",
    });
  }, [pathname]);
  return ref;
};

export default function Root() {
  const mainRef = usePageFade();
  return (
    <AppProvider>
      <div className={cn("relative flex h-screen w-full flex-col overflow-hidden bg-canvas", "desktop-app-container")}>
        <div ref={mainRef} className="relative h-full w-full overflow-hidden">
          <Outlet />
        </div>
      </div>
      <StartupIntro />
      <WorkspaceReveal />
    </AppProvider>
  );
}

export function HydrateFallback() {
  return <AppLoader />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  // A stale chunk failure surfaces here as React Router's own wrapper error
  // (the failed dynamic import itself never reaches a window event) — recover
  // the same way entry.client.tsx does instead of just showing the error page.
  if (import.meta.env.PROD && isStaleAssetError(error)) recoverFromStaleAsset();

  return <CustomErrorComponent error={error} />;
}
