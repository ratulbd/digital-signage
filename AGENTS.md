# Mandatory Agent & Extension Rules (Skill Attribution + 4-Pillar Synergy + Hermes Self-Evolving Loop + Dual Token Ledger)

This rule applies to **all AI coding agents, IDE models, subagents, and third-party extensions** (including Google Antigravity, Gemini CLI, Claude Code, Cursor, GitHub Copilot, Windsurf, Cline, Roo Code, and OpenCode) working in **Desh-IT Dash (`D-AI-Project-Digital-Dashboard`)**.

---

## 1. Mandatory Skill Activation, MCP Disclosure & Dual Token Ledger (Turn + Global Context)
Before writing code, designing systems/databases, debugging, or producing any output, you MUST check and apply the relevant global skills installed in:
- `~/.gemini/config/skills/`
- `~/.agents/skills/`

Whenever you write code, propose an architecture, debug, review, or give any substantive output, you **MUST include this exact 4-line dual attribution & token ledger block** at the top or bottom of your response:

> **Skills Used:** `<skill-name-1>`, `<skill-name-2>` *(or `None — General Reasoning`)*  
> **MCP Tools Used:** `<mcp-server-name>` *(e.g., `codebase-memory-mcp`, `context7`, `playwright`, `StitchMCP`, or `None`)*  
> **Token Impact (Turn):** **Used:** `~<X> tokens` | **Without Setup (Baseline):** `~<Y> tokens` | **Saved:** `~<Y-X> tokens (<Z>%)` — *<brief reason: e.g., AST graph query via codebase-memory-mcp vs full file read, /docs spec lookup, .trail learning reuse, or Ponytail YAGNI filter>*  
> **Global Context (Session):** **Active Window:** `~<W>k tokens` *(~<C>% Cached)* | **Steps:** `<S>` *(or `/compact` recommended if >60k)*

---

## 2. Automated Dual-Memory Scenario Dispatch Matrix (`codebase-memory-mcp` + `.trail/learnings/`)

- **AST Graph Project ID:** `D-AI-Project-Digital-Dashboard` (`2,158` nodes, `5,005` edges, `175` routes across `backend`, `web-cms`, `web-cms-light`, `android-tv`, and `android-tv-native`)
- **Episodic Memory Path:** `.trail/learnings/`
- **Prescriptive Blueprint Path:** `/docs/01_PRD.md` → `/docs/06_Plan.md`

| Scenario | Trigger / Intent | Tool Selected | Execution Mode & Ordering | Typical Token Savings |
| :--- | :--- | :--- | :--- | :--- |
| **A. Structural Navigation & Symbol Lookup** | *"Where is function X?", "Find callers of Y", "List methods in class Z", "Trace route to handler"* | `codebase-memory-mcp` (`project: "D-AI-Project-Digital-Dashboard"`) | **Single-Tool:** Call `search_graph`, `trace_path`, or `get_code_snippet`. Do NOT query narrative memory. | **85–95%** (~150 tokens vs reading entire source files) |
| **B. Architectural Intent & Past Context** | *"Why did we choose X?", "What is our auth convention?", "Explain architecture", "Onboard me"* | `.trail/learnings/` + `/docs/` | **Single-Tool:** Inspect `.trail/learnings/` and `/docs/01_PRD.md`–`06_Plan.md`. Do NOT scan AST code. | **60–80%** (~250 tokens vs grepping git history) |
| **C. Bug Investigation & Debugging** | *"Fix error X", "Tests failing in Y", "Investigate regression", "Why is this null?"* | **Both** (`.trail/learnings/` → `codebase-memory-mcp`) | **Strict 2-Phase Sequence:**<br>1. **Phase 1 (Experiential):** Check `.trail/learnings/` for `## Tried and ruled out` and known deployment quirks.<br>2. **Phase 2 (Structural):** Query `codebase-memory-mcp` (`trace_path`, `search_graph`) to locate the exact broken symbol call-chain. | **70–90%** (Eliminates 2–4 wasted trial-and-error debugging cycles) |
| **D. New Feature & Major Refactoring** | *"Implement feature X", "Refactor module Y", "Add API endpoint Z", "Migrate schema"* | **Both** (`/docs/` + `.trail/` → `codebase-memory-mcp`) | **Strict 2-Phase Sequence:**<br>1. **Phase 1 (Intent & Rules):** Read relevant `/docs/01_PRD.md`–`06_Plan.md` and `.trail/learnings/`.<br>2. **Phase 2 (Blast Radius):** Query `codebase-memory-mcp` for downstream callers across both `web-cms` and `web-cms-light`. | **65–85%** (Prevents architectural drift and broken imports) |

---

## 3. Selective Spec Loading Protocol (`context-architecture`)
1. **Always check `/docs/06_Plan.md` first** to understand current project phase and completed milestones.
2. **Load only the `/docs/*` files relevant to the current task:**
   - Scope / Role permissions → `/docs/01_PRD.md`
   - Route / Socket state machine / Pairing flow → `/docs/02_AppFlow.md`
   - UI / Tailwind / "Luminous Curator" tokens → `/docs/03_UI_Spec.md`
   - Backend API / GDrive / S3 / Media3 contracts → `/docs/04_TRD.md`
   - Prisma models / Storage keys → `/docs/05_Schema.md`
3. **Contract Synchronization:** Whenever a schema, route, or UI contract changes, update the matching `/docs/*.md` file and `/docs/06_Plan.md` in the same turn.

---

## 4. Hermes Self-Evolving Procedural Skill Loop
1. **Never Forget How a Problem Was Solved:** Record non-obvious bug root causes, environment quirks, or architectural trade-offs (`## Decided`, `## Tried and ruled out`, `## Watch out`) in `.trail/learnings/`.
2. **Auto-Generate Reusable Skills (`skill-creator`):** When solving a novel, repeatable 3+ step workflow, synthesize a new `SKILL.md` in `~/.gemini/config/skills/<skill-name>/SKILL.md` and `~/.agents/skills/<skill-name>/SKILL.md`.
3. **Self-Patch Existing Skills:** Immediately patch any outdated CLI flag or broken pattern in both global skill directories.
