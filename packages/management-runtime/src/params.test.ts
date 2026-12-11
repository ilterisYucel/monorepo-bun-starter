import { describe, expect, it } from "vitest";
import { siteParamsKey } from "./params";

describe("siteParamsKey — tek anahtar şeması", () => {
  it("fieldId ile sabit önek üretir", () => {
    expect(siteParamsKey("field-1")).toBe("management:params:field-1");
  });
});
