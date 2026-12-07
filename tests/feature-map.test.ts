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

  it("allows inline ellipses in prose or JSON snippets while rejecting standalone '...' placeholders", () => {
    const validWithEllipsis = `# Feature Map

## Feature: Application Submit
- **Reach:** Click Apply... and submit POST /api/apply with payload { firstName: ... }.
- **Proof:** Returns HTTP 200 and redirects to confirmation state.
`;
    expect(parseAndValidateFeatureMap(validWithEllipsis).valid).toBe(true);

    const standaloneEllipsis = `# Feature Map

## Feature: Application Submit
- **Reach:** Visit /apply
- **Proof:** ...
`;
    expect(parseAndValidateFeatureMap(standaloneEllipsis).valid).toBe(false);

    const placeholderVariants = [
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** ...\n  Followed by continuation text\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** Visit /flow\n- **Proof:** Initial line\n  - ...\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** \`...\`\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** Visit /flow\n- **Proof:** …\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** ... (fill in)\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## ...\n- **Reach:** Visit /flow\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: ... (fill in)\n- **Reach:** Visit /flow\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** \`…\`\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** Visit /flow\n- **Proof:** ....\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** "..."\n- **Proof:** Verified\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** Visit /flow\n- **Proof:** 1. ...\n`,
      `# Feature Map\n\n## Feature: Flow\n- **Reach:** > ...\n- **Proof:** Verified\n`,
    ];
    for (const md of placeholderVariants) {
      expect(parseAndValidateFeatureMap(md).valid).toBe(false);
    }

    const validMultilineWithEllipsis = `# Feature Map

## Feature: Multi-step Save
- **Reach:** Fill out the onboarding wizard
  and click Continue... on the summary step.
- **Proof:** HTTP 201 creates the record
  and confirmation banner renders.
`;
    expect(parseAndValidateFeatureMap(validMultilineWithEllipsis).valid).toBe(true);
  });
});
