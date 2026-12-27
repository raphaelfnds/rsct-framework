<!-- RSCT-GENERATED v=1.0.0 created=[CREATED_AT] sha256-body=[SHA_PLACEHOLDER] -->
name: ADR auto-learning
description: When identifying a permanent decision during conversation, ask if dev wants to record in documentation/decisions.md
type: feedback

During any session, when a decision meets ANY criterion below, ask the
developer where to record it. **Three distinct artifacts, three distinct
kinds of record (CAP-32 / CAP-54):**

`documentation/decisions.md` — POSITIVE / ADOPTED decisions:
- Decision with no defined expiration (permanent or indefinite)
- Technology, library, pattern, or architectural choice
- Firm business or technical constraint ("we always do X")
- Explicit choice not to implement something
- Result of a debate where one alternative was chosen

`documentation/knowledge/anti-decisions.md` — REJECTED / ABANDONED:
- An approach the team explicitly rejected AFTER TRYING it
- A pattern repeatedly proposed but knowingly ruled out (so future
  proposals can be deflected with prior reasoning)
- A migration / rewrite that was rolled back with the reason

`CONVENTIONS.md` (project root) — PRESCRIPTIVE conventions for NEW code:
- A standing rule every new file follows (naming, schema/migration
  patterns, identifier language, the mold for a new module)
- Consulted BEFORE writing code; it often derives from an ADR in
  decisions.md

Choosing: if you would say "we do X" → decisions.md. If you would say
"we explicitly avoid X because we tried Y and it failed" →
anti-decisions.md. If you would say "all new code must do X" (a standing
rule, not a one-time choice) → CONVENTIONS.md.

decisions.md format: firm premises (#N) for non-negotiable constraints,
or durable ADRs (ADR-NNN, append-only) with context, alternatives,
decision, consequences. Never rewrite — append (an entry's optional
`**Applies to**: <glob>, <glob>` line is metadata: adding or fixing it is
not a rewrite). anti-decisions.md
format: entries are headed `### AD-NNN — <title>`, sequential and
append-only, carrying what was tried, why it failed and the date. The
heading shape is not optional — it is what the abandoned-path
cross-check binds to. See ~/.rsct/doc-templates/knowledge/anti-decisions.md.template
for the full entry structure.

Why: Decisions are forgotten if not recorded; later sessions or new
team members repeat closed debates. ADRs preserve the *why* that
`git log` does not. Anti-decisions capture the failure modes that are
invisible from current code — without them, the next session will
keep proposing the abandoned approaches. Ref.: §H of CLAUDE.md.

How to apply: Listen for permanent or firm decisions during
conversation. When one occurs, ask the dev which file fits (or pick
yourself if the choice is obvious: "we do X" → decisions; "we tried X
and dropped it" → anti-decisions; "all new code must do X" →
CONVENTIONS.md). Propose registration once. If
accepted, append to the appropriate file. Never rewrite prior
entries.
