---
title: Lessons
type: lesson
status: verified
sources:
  - {path: docs/raw/decisions/2026-01-15-utc-dates.md}
updated_at_commit: demo
---
- <a id="utc-days"></a>**Report days:** formatting with local-time getters shifts records near midnight to another day. Because reports are merged across regions, format days in UTC. (source: `formatDay`; rationale: docs/raw/decisions/2026-01-15-utc-dates.md)
