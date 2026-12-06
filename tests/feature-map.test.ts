import { describe, expect, it } from "vitest";
import { parseAndValidateFeatureMap } from "../src/core/feature-map.js";

describe("feature map", () => {
  it("accepts well-formed features with Reach and Proof", () => {
    const md = `# Feature Map

## Feature: Checkout Discount
- **Reach:** Visit \`/\`, enter \`SAVE20\` in discount field, click Apply
- **Proof:** Total updates from \`$54.98\` to \`$44.98\` and screenshot shows applied badge

## Feature: Boundary Gate
- **Reach:** Run \`potetobuild check-boundaries .\`
- **Proof:** Exits 0 on clean repo and exits 1 with file:line on forbidden import
`;
    const result = parseAndValidateFeatureMap(md);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.features).toHaveLength(2);
    expect(result.features[0]?.name).toBe("Checkout Discount");
  });

  it("rejects missing Proof or placeholder tokens", () => {
    const missingProof = `# Feature Map

## Feature: Login
- **Reach:** Go to /login
`;
    expect(parseAndValidateFeatureMap(missingProof).valid).toBe(false);

    const placeholder = `# Feature Map

## Feature: Login
- **Reach:** Go to /login
- **Proof:** TBD
`;
    const res = parseAndValidateFeatureMap(placeholder);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => /placeholder|TBD/i.test(e))).toBe(true);
  });
});
