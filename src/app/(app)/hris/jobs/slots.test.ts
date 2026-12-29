import { describe, expect, it } from "vitest";
import { readCompetencySlots } from "./slots";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe("직무기술서 연결 역량 칸 읽기", () => {
  it("칸이 없었으면 기존 연결을 유지하도록 undefined", () => {
    expect(readCompetencySlots(form({}))).toBeUndefined();
    expect(readCompetencySlots(form({ compSlots: "abc", compId1: "a" }))).toBeUndefined();
  });
  it("칸이 있고 모두 비었으면 연결을 비운다", () => {
    expect(readCompetencySlots(form({ compSlots: "3", compId1: "" }))).toEqual([]);
  });
  it("고른 칸만 읽고 최대 20개까지만 읽는다", () => {
    expect(readCompetencySlots(form({ compSlots: "2", compId2: "b", compLevel2: "4" }))).toEqual([
      { competencyId: "b", requiredLevel: 4, required: true },
    ]);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`compId${i + 1}`, "x"]));
    expect(readCompetencySlots(form({ compSlots: "999", ...many }))).toHaveLength(20);
  });
});
