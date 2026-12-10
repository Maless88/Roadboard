# PLAN.md — Roadboard 2.0

## AI Workflow Loop (Wave 2)

- [x] feat-workflow-role-config — Per-role adapter config + briefing templates
- [x] feat-workflow-loop-runner — Loop runner run --slug (Analyst↔Architect)

## AI Workflow

- [x] feat-ai-workflow-templates — Intake folders and templates
- [x] feat-agent-workflow-cli — Workflow CLI (status, intake, lint stub, report stub, ready stub)
- [x] feat-agent-workflow-lint-ready — Lint validation + ready gate
- [x] feat-agent-workflow-report — Final report packaging
- [x] feat-agent-workflow-queue-sync — Queue sync and TASK_LIST integration
- [x] docs-agent-workflow-protocol — Documentation and operating protocol
- [x] feat-agent-workflow-cli-adapters — Optional model CLI adapters
- [x] enh-agent-workflow-version-flag — `--version` flag on root CLI

## LLM Runtime

- [x] feat-llm-runtime-capability-contract — ADR + contratto capability
- [x] LLM Runtime — Provider registry e detection
- [x] LLM Runtime — Adapter openai-compatible e Ollama baseline
- [x] LLM Runtime — Adapter nativi OpenAI Anthropic Gemini
- [x] LLM Runtime — Router ruoli policy e budget
- [x] LLM Runtime — Diagnostica configurazione utente
- [x] LLM Runtime — Integrazione agenti e context pack
- [x] LLM Runtime — Test matrix e documentazione provider

## Docs / MCP guide

- [x] feat-mcp-guide-refresh — Refresh schema Zed/VSCode/Claude Code in /mcp-guide page
- [x] feat-mcp-setup-wizard — Wizard interattivo /mcp-guide a 5 step
- [x] feat-mcp-update-project-tool — Tool MCP update_project (nome, descrizione, stato di un progetto esistente)

## CodeFlow Stabilization

- [x] feat-ai-p0-01-drift-validation — Drift validation baseline + runbook
- [x] feat-ai-p0-02-outbox-audit — Outbox audit + alert backlog
- [x] feat-ai-p0-03-impact-precomputation — ImpactAnalysis behavior + orphan check

### CodeFlow / Graph DB migration

- [x] CF-GDB-03b-A — Pre-mirror extension (Link/Annotation + node fields + backfill)
- [x] CF-GDB-03b-B — Impact read swap (flag-gated, Cypher reverse-BFS)
- [x] CF-GDB-03b-C — Getter cutover (getNode/getGraph/getSnapshot flag-gated Cypher) — retire bloccato, vedi D/E
- [x] CF-GDB-03b-D — Write path Memgraph-direct (flag-gated)
- [x] CF-GDB-03b-E — Retire Postgres tables + GraphSyncService (stop-point gated)

## Project Visibility — Per-User Archive & Card UX

- [x] feat-per-user-archive — Archiviazione progetto per-utente (visual only)
- [x] fix-dashboard-card-empty-snapshot — Distinguere "snapshot non disponibile" da "progetto vuoto"

## Deep Code Map (Wave 6)

- [x] feat-deep-code-map-adr-schema — ADR schema Memgraph File/Symbol
- [x] BullMQ job deep-code-scan in worker-jobs (ts-morph walker)

### Atlas / Domain grouping

- [x] CF-22 — Domain grouping CRUD + drag-drop UI
- [x] CF-22-enh — Drag-drop nativo Atlas (sostituisce click-to-assign in canvas)

### Agent context tooling

- [x] CF-19 — MCP `get_architecture_snapshot` (compact contract)
- [x] CF-20 — Decision-Aware Graph sub-view (Atlas)
- [x] CF-21 — Agent Context panel (snapshot viewer)
- [x] CF-23 — Auto-attach snapshot in `create_handoff`

## UX & Vibe Coding

- [x] UX-naming — convenzione titoli `Area — descrizione` + retrofit task attivi
- [x] UX-mcp-naming — MCP guidance soft warning su titoli legacy
- [x] UX-skeletons — Skeleton + empty states su project card
- [x] UX-coordinator — Vista web /coordinator read-only sui tasks
- [x] UX-tasklist — Script tasks:list genera TASK_LIST.md a root
- [x] UX-toasts — Toast unificate per Server Actions success/error
- [x] UX-i18n — Glossario IT/EN + pass coerenza dizionari
- [x] UX-mcp-guide — Wizard completion (verify live + token gen + 5 nuovi client)

## AI Assistant

- [x] AI-chatbot-foundation — Chatbot multi-provider (OpenAI / Anthropic / Ollama) per-utente
- [x] feat-tool-approval-store-api — HITL permessi-tool agente: store, API core-api e tool MCP di approvazione
- [x] feat-tool-approval-bridge-ui — HITL permessi-tool agente: wiring bridge, catena timeout e UI di approvazione

## Project Discovery

- [x] PD-thumbnail — Preview thumbnail home progetto (homeUrl auto + upload fallback)

## Wave 4 / Team management

- [x] W4-06 — Link "Gestisci inviti" da Settings a pagina team (UI invite canonical in /teams/:slug)

## Observability / Audit

- [x] audit-01 — Gap coverage ActivityEvent + restore tab Audit (filtri estesi)

## MCP Permissions / Audit hardening (Sprint 2)

- [x] enh-contributors-effective-grants — Visibilità grant effettivi (direct + team-inherited) nella tab Contributors
- [x] feat-audit-mcp-token-id — Traccia `mcpTokenId` in ActivityEvent per eventi MCP (actorType `mcp_token`)

## AI Workflow — Hardening dei gate di review

- [x] enh-output-gate-file-verdict — Verdetto output-gate scritto nel prompt file dall'Analyst (niente parsing stdout)
- [x] enh-analyst-integrity-guard — Integrity guard sui passi Analyst (working tree + round nel log)
- [x] enh-single-task-in-run-guard — Vincolo single-task-in-run per il diff di review-output
- [x] enh-workflow-spawn-hardening — Timeout e transcript sugli spawn degli agenti

## AI Workflow — Rifiniture dei gate di review (follow-up)

- [x] enh-analyst-reeval-from-scratch — Analyst rivaluta il diff corrente da zero (no carry-over)
- [x] enh-worktree-per-task-review — Worktree per-task per isolare il diff di review-output

## Memory — Governance deterministica

- [x] enh-memory-audit-current-state — Audit agent_memories + memory_entries e golden-set di casi reali

## AI Workflow — Contesto ottimizzato per i subagent

- [x] enh-claude-md-slim-operating-model — CLAUDE.md snello, protocollo operativo in docs/ai-workflow/operating-model.md
- [x] enh-task-context-compact — prepare_task_context compatto (project/sibling/memorie deduplicate)
- [ ] feat-index-done-prompt-lessons — Lezioni dai prompt conclusi indicizzate come memory_entries
- [ ] feat-memory-entries-hybrid-search — Ricerca ibrida FTS + pgvector su memory_entries e in prepare_task_context

## Portable project (P2 — RoadBoard side)

- [x] Contract core package @roadboard/portable-project (parser, validator, builder, fixtures)
- [x] core-api export/import endpoints (previews, transaction, copy names, team authorisation)
- [x] Web app: Export project dialog and Import project dialog with preview
- [x] Cross-install exchange tests CB⇄RB (scripts/portable-exchange.sh)
