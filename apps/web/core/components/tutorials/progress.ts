// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

/**
 * Which tutorials a person has finished or skipped, kept in this browser per person. "Skip all"
 * stops every tour from starting on its own; the ? buttons and Help › Restart tutorials still work.
 * `experience` is their answer to "Have you used a tool like this before?" (null: not asked yet).
 */
export type TExperience = "new" | "experienced";
export type TTutorialProgress = { skipAll: boolean; done: string[]; experience: TExperience | null };

const EMPTY: TTutorialProgress = { skipAll: false, done: [], experience: null };
const key = (userId: string) => `qq-tutorials:v1:${userId}`;

export const readProgress = (userId: string, storage: Pick<Storage, "getItem"> = localStorage): TTutorialProgress => {
  try {
    const saved = JSON.parse(storage.getItem(key(userId)) ?? "null") as Partial<TTutorialProgress> | null;
    const experience = saved?.experience === "new" || saved?.experience === "experienced" ? saved.experience : null;
    return { skipAll: saved?.skipAll === true, done: Array.isArray(saved?.done) ? saved.done : [], experience };
  } catch {
    return { ...EMPTY };
  }
};

const write = (userId: string, progress: TTutorialProgress, storage: Pick<Storage, "setItem">) => {
  try {
    storage.setItem(key(userId), JSON.stringify(progress));
  } catch {
    // Private windows can refuse storage; the tour then simply shows again next time.
  }
};

export const markTourDone = (userId: string, tourId: string, storage: Storage = localStorage) => {
  const progress = readProgress(userId, storage);
  if (!progress.done.includes(tourId)) write(userId, { ...progress, done: [...progress.done, tourId] }, storage);
};

export const skipAllTours = (userId: string, storage: Storage = localStorage) =>
  write(userId, { ...readProgress(userId, storage), skipAll: true }, storage);

/** Starting over keeps the answer to the experience question, so it is not asked again. */
export const restartTours = (userId: string, storage: Storage = localStorage) =>
  write(userId, { ...EMPTY, experience: readProgress(userId, storage).experience ?? "new" }, storage);

/** New to tools like this: the tours start on each page. Used one before: they wait for the ? button. */
export const answerExperience = (userId: string, experience: TExperience, storage: Storage = localStorage) =>
  write(userId, { ...readProgress(userId, storage), experience, skipAll: experience === "experienced" }, storage);

/** A tour starts by itself only once the question is answered, the first time, and never after "Skip all". */
export const shouldAutoStart = (progress: TTutorialProgress, tourId: string) =>
  progress.experience !== null && !progress.skipAll && !progress.done.includes(tourId);
