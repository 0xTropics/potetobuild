export interface FeatureEntry {
  name: string;
  reach: string;
  proof: string;
  line: number;
}

export interface FeatureMapValidationResult {
  valid: boolean;
  features: FeatureEntry[];
  errors: string[];
}

const WORD_PLACEHOLDER_RE = /\b(?:TODO|TBD|FIXME|XXX)\b|<fill\b|<placeholder\b/i;
const ELLIPSIS_PLACEHOLDER_RE = /^(?:(?:[-*>]|[0-9]+\.)\s+)?(?:["'`]?(?:\.{3,}|…)["'`]?)(?:\s*\([^)]*\))?$/;

function hasPlaceholderToken(text: string): boolean {
  return WORD_PLACEHOLDER_RE.test(text) || ELLIPSIS_PLACEHOLDER_RE.test(text.trim());
}

/**
 * Parse and validate a `.verify/feature-map.md` file.
 */
export function parseAndValidateFeatureMap(markdown: string): FeatureMapValidationResult {
  const lines = markdown.split(/\r?\n/);
  const sections: Array<{ name: string; line: number; bodyLines: string[] }> = [];
  let current: { name: string; line: number; bodyLines: string[] } | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      if (current) sections.push(current);
      const rawHeading = h2[1]!.trim();
      const cleanedName = rawHeading.replace(/^Feature:\s*/i, "").trim();
      current = { name: cleanedName, line: idx + 1, bodyLines: [] };
      continue;
    }
    if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) sections.push(current);

  const errors: string[] = [];
  const features: FeatureEntry[] = [];

  if (sections.length === 0) {
    errors.push("Feature map must define at least one '## <Feature>' section.");
    return { valid: false, features, errors };
  }

  for (const sec of sections) {
    if (!sec.name) {
      errors.push(`Line ${sec.line}: Feature heading cannot be empty.`);
      continue;
    }
    if (hasPlaceholderToken(sec.name)) {
      errors.push(`Line ${sec.line}: Feature name '${sec.name}' contains a placeholder token.`);
    }

    let reach = "";
    let proof = "";
    let reachHasPlaceholder = false;
    let proofHasPlaceholder = false;
    let activeField: "reach" | "proof" | null = null;

    for (const rawLine of sec.bodyLines) {
      const trimmed = rawLine.trim();
      const fieldMatch = /^(?:[-*]\s+)?\*\*(Reach|Proof):\*\*\s*(.*)$/i.exec(trimmed);
      if (fieldMatch) {
        const key = fieldMatch[1]!.toLowerCase() as "reach" | "proof";
        const val = fieldMatch[2]!.trim();
        activeField = key;
        if (key === "reach") {
          reach = val;
          if (val && hasPlaceholderToken(val)) reachHasPlaceholder = true;
        } else {
          proof = val;
          if (val && hasPlaceholderToken(val)) proofHasPlaceholder = true;
        }
        continue;
      }

      if (/^(?:[-*]\s+)?\*\*[A-Za-z][^*]*:\*\*/.test(trimmed)) {
        activeField = null;
        continue;
      }

      if (activeField && trimmed.length > 0) {
        if (hasPlaceholderToken(trimmed)) {
          if (activeField === "reach") reachHasPlaceholder = true;
          else proofHasPlaceholder = true;
        }
        if (activeField === "reach") {
          reach = reach ? `${reach} ${trimmed}` : trimmed;
        } else {
          proof = proof ? `${proof} ${trimmed}` : trimmed;
        }
      }
    }

    if (!reach) {
      errors.push(`Feature '${sec.name}' (line ${sec.line}) is missing a non-empty '**Reach:**' entry.`);
    } else if (reachHasPlaceholder || hasPlaceholderToken(reach)) {
      errors.push(`Feature '${sec.name}' (line ${sec.line}) '**Reach:**' contains a placeholder token.`);
    }

    if (!proof) {
      errors.push(`Feature '${sec.name}' (line ${sec.line}) is missing a non-empty '**Proof:**' entry.`);
    } else if (proofHasPlaceholder || hasPlaceholderToken(proof)) {
      errors.push(`Feature '${sec.name}' (line ${sec.line}) '**Proof:**' contains a placeholder token.`);
    }

    features.push({
      name: sec.name,
      reach,
      proof,
      line: sec.line,
    });
  }

  return {
    valid: errors.length === 0,
    features,
    errors,
  };
}
