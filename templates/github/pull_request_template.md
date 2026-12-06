## Door Classification
- [ ] `TWO_WAY_DOOR` (reversible; automated checks + proof bundle govern merge)
- [ ] `HUMAN_REVIEW_REQUIRED` (`check-doors` flagged irreversible path/pattern; explain blast radius below)

## Verification Proof Bundle
- **Static gate (`verify:static`):** PASS / FAIL
- **Runtime gate (`verify:runtime`):** PASS / FAIL
- **Proof summary (`.verify/artifacts/latest/proof.md` — artifacts stay gitignored; paste summary and attach screenshots here):**

## Independent Grade (`pb-grade`)
- **Grader model/provider (different family from builder):**
- **Verdict:** PASS / CHANGES_REQUIRED
- **Open findings fixed:**

## Ratchet Check (`pb-ratchet`)
- If any human correction or escaped bug occurred, link the new deterministic check and its red-to-green verification.
