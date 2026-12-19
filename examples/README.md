# Examples

Reference projects showing what an rsct-managed codebase looks like.

| Example | State | Notes |
|---|---|---|
| `java-spring/` | Partly filled | Filled: `documentation/architecture.md`, `decisions.md`, `modules/auth.md`, `impact/auth.md` and `tests/README.md`. Stubs: `documentation/README.md`, `setupdeveloper.md`, `modules/tenant.md`, `impact/README.md` and `impact/tenant.md`. Its `CLAUDE.md` is a condensed §A–§H protocol from 1.0.0, shorter than the one `/rsct-setup` writes today ([`../rules/`](../rules/)) and without the `rsct-mcp` tools or the §I–§M conduct rules (2.21.0). It pre-dates F0 (the knowledge-graph milestone) — `documentation/knowledge/` and `documentation/infrastructure.md` are not yet shown — and the roadmap and the requirements (2.29.0), which are not shown either: see [`../doc-templates/roadmap.md.template`](../doc-templates/roadmap.md.template) and [`../doc-templates/requirements.md.template`](../doc-templates/requirements.md.template); its out-of-scope list is still in `decisions.md`. For the full M1 shape (knowledge graph + infrastructure), see the templates a real install renders: [`../doc-templates/knowledge/`](../doc-templates/knowledge/) and [`../doc-templates/infrastructure.md.template`](../doc-templates/infrastructure.md.template). (The framework repo is deliberately NOT rsct-managed — it has no `documentation/` of its own.) |
| `react-ts/` | Skeleton only | README placeholder — a populated TypeScript/React example is planned. |

Both examples are single-repo (`mono`) projects. For the multi-repo / org-universe
flow — topology modes, contracts, and the producer-vs-consumer gate — see
[`../docs/multi-repo.md`](../docs/multi-repo.md).

For a tour of the companion MCP server, see
[`../mcp-server/README.md`](../mcp-server/README.md) — the M1
(Recall), M2 (Enforcement), and M3 (V phase + L4 phase machine +
L3 personas + Tutor + issue capture) surfaces all live there. The
server currently ships 42 tools and 5
resources, including the four §C-gated mutating ops (commit / push /
merge + rebase/squash), the SessionStart sanitizer hook, the PreToolUse
edit-scope guard, the full R→S→V→C→T→REVIEW phase cycle, the
6 personas, and bilingual (EN + pt-BR) keyword heuristics for
`rsct_classify_task` and `rsct_auto_persona`.
