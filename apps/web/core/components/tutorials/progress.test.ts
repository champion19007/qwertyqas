// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { answerExperience, markTourDone, readProgress, restartTours, shouldAutoStart, skipAllTours } from "./progress";

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  } as unknown as Storage;
};

describe("tutorial progress", () => {
  it("starts each tour once, stops all after skip-all, and starts over after a restart", () => {
    const storage = memory();
    // Nothing starts before the experience question is answered.
    expect(shouldAutoStart(readProgress("u1", storage), "welcome")).toBe(false);
    answerExperience("u1", "new", storage);
    answerExperience("u2", "new", storage);
    expect(shouldAutoStart(readProgress("u1", storage), "welcome")).toBe(true);

    markTourDone("u1", "welcome", storage);
    expect(shouldAutoStart(readProgress("u1", storage), "welcome")).toBe(false);
    expect(shouldAutoStart(readProgress("u1", storage), "cycles")).toBe(true);
    // Another person on the same browser has their own progress.
    expect(shouldAutoStart(readProgress("u2", storage), "welcome")).toBe(true);

    skipAllTours("u1", storage);
    expect(shouldAutoStart(readProgress("u1", storage), "cycles")).toBe(false);

    restartTours("u1", storage);
    expect(readProgress("u1", storage)).toEqual({ skipAll: false, done: [], experience: "new" });
  });

  it("keeps the tours waiting for people who have used a tool like this, until they restart them", () => {
    const storage = memory();
    answerExperience("u1", "experienced", storage);
    expect(shouldAutoStart(readProgress("u1", storage), "welcome")).toBe(false);
    restartTours("u1", storage);
    expect(readProgress("u1", storage).experience).toBe("experienced");
    expect(shouldAutoStart(readProgress("u1", storage), "welcome")).toBe(true);
  });

  it("treats unreadable saved data as a fresh start", () => {
    const storage = memory();
    storage.setItem("qq-tutorials:v1:u1", "{not json");
    expect(readProgress("u1", storage)).toEqual({ skipAll: false, done: [], experience: null });
  });
});
