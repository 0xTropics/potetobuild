# <Project Name> — Fix Request

> **One bug or screenshot?** Skip this file. Paste it straight into chat with `Run pb-fix on this`.
>
> **How to use with an agent:** This template is optional, for multi-item client bug/feature batches. Copy one item block per bug or small feature, fill in what you know, then paste the whole file into chat with `Run pb-fix on this`. The agent asks about anything unclear in one batch and never invents scope.

## Item 1 (Bug)
- **Where / Flow:** <fill page, route, or `.verify/feature-map.md` flow id>
  - Steps to reach it: <fill clicks/inputs that trigger the bug>
  - Seen on: <fill account or role, browser or device, and whether it happens every time>
- **What's wrong / Goal:** <fill what happens now, in one or two sentences>
- **Expected behavior:** <fill what should happen instead>
- **Screenshot / Error log:** <fill attached screenshot, console error, or stack trace, or "none">
- **Out of scope / Do not touch:** <fill files, pages, copy, or behavior that must stay as they are, or "none">

## Item 2 (Small Feature)
- **Where / Flow:** <fill page, route, or `.verify/feature-map.md` flow id the change belongs to>
  - Steps to reach it: <fill how a user gets there>
- **What's wrong / Goal:** <fill the small change wanted and who it is for>
- **Expected behavior:** <fill what the user sees or can do once it is done>
- **Screenshot / Error log:** <fill mockup or reference screenshot, or "none">
- **Out of scope / Do not touch:** <fill related ideas that are NOT part of this item, or "none">

Copy a block for each extra item (`## Item 3 (Bug)`, `## Item 4 (Small Feature)`, ...) and delete any block you do not need.

## Constraints & Decisions
- **Copy & design rules:** <fill exact wording, brand or design-system rules, or "match the existing page">
- **Priority:** <fill the order to work the items in>
- **Deadline:** <fill date, or "none">
- **Combine overlapping items into one PR?** <fill yes / no / "agent decides when items touch the same files">
- **Decisions already made:** <fill client approvals or options already ruled out, or "none">
