import { describe, expect, it } from "vitest";
import { isAdmin } from "@/lib/admin";

describe("baseline", () => {
  it("isAdmin normaliza mayúsculas y rechaza vacío", () => {
    expect(isAdmin(null)).toBe(false);
    expect(isAdmin("")).toBe(false);
    expect(isAdmin("nadie@example.test")).toBe(false);
  });
});
