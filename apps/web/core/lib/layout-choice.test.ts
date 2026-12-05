// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { effectiveMode, layoutFromExperience, readLayout, setLayout } from "./layout-choice";

const memory = () => {
  const values = new Map<string, string>();
  return {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
  };
};

describe("layout choice", () => {
  it("starts new people on Simple and experienced people on Project manager", () => {
    expect(layoutFromExperience("new")).toBe("simple");
    expect(layoutFromExperience("experienced")).toBe("agile");
  });

  it("keeps each person's choice apart and ignores unknown values", () => {
    const storage = memory();
    setLayout("alice", "agile", storage);
    expect(readLayout("alice", storage)).toBe("agile");
    expect(readLayout("bob", storage)).toBeNull();
    storage.setItem("qq-layout:v1:bob", "huge");
    expect(readLayout("bob", storage)).toBeNull();
  });

  it("follows the person's choice, else the workspace default", () => {
    expect(effectiveMode("simple", "enterprise")).toBe("startup");
    expect(effectiveMode("agile", "startup")).toBe("enterprise");
    expect(effectiveMode(null, "startup")).toBe("startup");
  });
});
