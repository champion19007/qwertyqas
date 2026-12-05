// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useCallback, useEffect, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useParams, usePathname } from "next/navigation";
import { driver } from "driver.js";
// oxlint-disable-next-line import/no-unassigned-import -- the tour library's base styles
import "driver.js/dist/driver.css";
import { EIssuesStoreType } from "@plane/types";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { useCycle } from "@/hooks/store/use-cycle";
import { useIssues } from "@/hooks/store/use-issues";
import { useModule } from "@/hooks/store/use-module";
import { useProject } from "@/hooks/store/use-project";
import { useUser } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import { createPracticeProject } from "./practice";
import { layoutFromExperience, setLayout } from "@/lib/layout-choice";
import { ExperienceQuestion } from "./experience-question";
import { answerExperience, markTourDone, readProgress, shouldAutoStart, skipAllTours } from "./progress";
import type { TExperience } from "./progress";
import type { TTour } from "./tours";
import { TOURS, tourForPath, workspacePath } from "./tours";

/** Events the ? buttons and the Help menu send to start a tour or the practice project. */
export const TOUR_EVENT = "qq:tour";
export const PRACTICE_EVENT = "qq:practice";
export const startTour = (id: string) => window.dispatchEvent(new CustomEvent(TOUR_EVENT, { detail: id }));
export const startPractice = () => window.dispatchEvent(new Event(PRACTICE_EVENT));

/** A step's element, only when it is actually on screen (a collapsed sidebar's links are not). */
const visibleTarget = (target?: string) => {
  if (!target) return undefined;
  // The first copy that is on screen: phones and desktops can each hide one of two, and a collapsed
  // sidebar keeps its links just off the left edge.
  return [...document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)].find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth;
  });
};

const footerButton = (label: string, className: string, onClick: () => void) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.className = className;
  button.addEventListener("click", onClick);
  return button;
};

/**
 * Asks once whether the person has used a tool like this before, then starts each page's tour the
 * first time someone new opens it (unless they chose "Skip all tutorials"),
 * replays a tour when a ? button asks, and creates the practice project. Mounted once per workspace.
 */
export const TutorialHost = observer(function TutorialHost() {
  const { workspaceSlug } = useParams();
  const slug = workspaceSlug?.toString() ?? "";
  const pathname = usePathname() ?? "";
  const router = useAppRouter();
  const { data: user } = useUser();
  const userId = user?.id;
  const { createProject, joinedProjectIds, getPartialProjectById } = useProject();
  const {
    issues: { createIssue },
  } = useIssues(EIssuesStoreType.PROJECT);
  const { createCycle } = useCycle();
  const { createModule } = useModule();
  const running = useRef(false);
  // The answer to "Have you used a tool like this before?", read once the person is known.
  const [experience, setExperience] = useState<TExperience | null | undefined>(undefined);
  useEffect(() => {
    if (userId) setExperience(readProgress(userId).experience);
  }, [userId]);

  const practice = useCallback(async () => {
    if (!slug) return;
    try {
      const projectId = await createPracticeProject({
        projects: joinedProjectIds.flatMap((id) => {
          const project = getPartialProjectById(id);
          return project ? [{ id, name: project.name, identifier: project.identifier }] : [];
        }),
        createProject: (data) => createProject(slug, data),
        createWorkItem: (id, data) => createIssue(slug, id, data),
        createCycle: (id, data) => createCycle(slug, id, data),
        createModule: (id, data) => createModule(slug, id, data),
      });
      setToast({
        type: TOAST_TYPE.SUCCESS,
        title: "Practice project ready",
        message: "Each work item says what to try. Delete the project from its settings when you are done.",
      });
      router.push(`/${slug}/projects/${projectId}/issues/`);
    } catch {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not create the practice project", message: "Try again." });
    }
  }, [slug, joinedProjectIds, getPartialProjectById, createProject, createIssue, createCycle, createModule, router]);

  const run = useCallback(
    (tour: TTour) => {
      if (!userId || running.current) return;
      running.current = true;
      const last = tour.steps.length - 1;
      const tourDriver = driver({
        popoverClass: "qq-tour",
        showProgress: tour.steps.length > 1,
        progressText: "{{current}} of {{total}}",
        nextBtnText: "Next",
        prevBtnText: "Back",
        doneBtnText: "Done",
        // A stray click on the dimmed page moves on instead of ending (and marking done) the tour;
        // ×, Esc and the two skip links still close it.
        overlayClickBehavior: "nextStep",
        stagePadding: 6,
        stageRadius: 10,
        steps: tour.steps.map((step) => ({
          element: () => visibleTarget(step.target) as Element,
          popover: { title: step.title, description: step.body },
        })),
        onPopoverRender: (popover, { state }) => {
          // Two ways out at every step: this tour only, or every tutorial.
          const skips = document.createElement("div");
          skips.className = "qq-tour-skips";
          skips.append(
            footerButton("Skip this tour", "qq-tour-link", () => tourDriver.destroy()),
            footerButton("Skip all tutorials", "qq-tour-link", () => {
              skipAllTours(userId);
              tourDriver.destroy();
            })
          );
          // The last welcome step's main action, full width above Back and Done.
          if (tour.offerPractice && state.activeIndex === last) {
            popover.footer.before(
              footerButton("Create practice project", "qq-tour-practice", () => {
                tourDriver.destroy();
                void practice();
              })
            );
          }
          popover.wrapper.append(skips);
        },
        onDestroyed: () => {
          markTourDone(userId, tour.id);
          running.current = false;
        },
      });
      tourDriver.drive();
    },
    [userId, practice]
  );

  // First visit to a page with a tour: start it once the page has drawn. Not in automated browsers
  // (Playwright, Selenium set navigator.webdriver): the overlay would block every scripted click.
  useEffect(() => {
    if (!userId || !slug || !experience || navigator.webdriver) return;
    const tour = tourForPath(workspacePath(pathname, slug));
    if (!tour || !shouldAutoStart(readProgress(userId), tour.id)) return;
    const timer = window.setTimeout(() => run(tour), 1200);
    return () => window.clearTimeout(timer);
  }, [pathname, slug, userId, run, experience]);

  // Replays from the ? buttons, and the practice project from the Help menu.
  useEffect(() => {
    const onTour = (event: Event) => {
      const tour = TOURS.find((value) => value.id === (event as CustomEvent<string>).detail);
      if (tour) run(tour);
    };
    const onPractice = () => void practice();
    window.addEventListener(TOUR_EVENT, onTour);
    window.addEventListener(PRACTICE_EVENT, onPractice);
    return () => {
      window.removeEventListener(TOUR_EVENT, onTour);
      window.removeEventListener(PRACTICE_EVENT, onPractice);
    };
  }, [run, practice]);

  // Asked once per person (not in automated browsers, like the tours).
  if (!userId || !slug || experience !== null || navigator.webdriver) return null;
  return (
    <ExperienceQuestion
      onAnswer={(answer) => {
        answerExperience(userId, answer);
        setLayout(userId, layoutFromExperience(answer));
        setExperience(answer);
      }}
    />
  );
});
