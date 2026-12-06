# Cliponaut Project State

**Snapshot date:** 2026-12-06  
**Scope:** Production reference, current development checkout, and evidence boundaries. This is not a release certification or a claim that every intended editing capability is complete.

## Current production

- **Verified baseline:** `9811528dd023c08ad079ab415fd1db51ffc86398` — `Fix HyperFrames srcdoc composition scaling`.
- Read-only Railway metadata for project `mellow-mindfulness`, environment `production`, service `promptcut-mvp` shows this as the latest successful deployment, created 2026-12-05 14:09 UTC. Railway reports no staged environment changes. GitHub has the same commit and both Vercel and Railway checks report success.
- Production source at this revision is available in [GitHub](https://github.com/mohdayaan007/promptcut-mvp/tree/9811528dd023c08ad079ab415fd1db51ffc86398).
- Railway shows the existing `cliponaut-worker` and PostgreSQL services separately. No service or production setting was changed for this state review.

## Current local development checkout

- The available workspace is a separate branch, `codex/ugc-editor-48h`, at `d01feb199f3ac76cdefd009d01fb0b3911066a29`, with extensive modified and untracked work.
- It is not the production baseline and must not be used to infer the deployed feature set. No local work was reset, discarded, or treated as production evidence.

## Implemented in the production revision

- The established job-oriented editing path remains part of the production application: private uploads, durable PostgreSQL edit jobs, the separate Railway worker, media validation, FFmpeg execution, private outputs, and controlled result access.
- The `/editor` client has stable project/source identities, browser-local project and media persistence, a timeline, preview, undo/history, and a server project-edit route. The route authenticates the Cliponaut account and validates the signed project identity against that account.
- The project edit route can use a project-scoped Claude Messages agent, and the validated tool boundary includes bounded source reordering, trim, undo, and basic text-layer operations. These are implemented operations, not evidence that all creative requests or the complete editor are accepted.
- The NIVEA preview sizing correction is in this production revision. The founder reports visually verifying in Arc that the portrait preview now scales correctly in fullscreen. This verifies the reported scaling defect only; it does not establish quality across every format or project.
- HyperFrames `0.9.39`, bundled font assets, typography tooling, and local render/test infrastructure exist in the repository. Feature presence alone does not certify professional output quality or preview/export parity.

## Claude access and spending controls

- The production project-edit route uses founder-specific server-side checks: founder testing enabled, explicit spending approval, a configured founder subscriber ID matching the authenticated account, and a ceiling of exactly `$1`.
- This production route does not use `CLIPONAUT_PUBLIC_CLAUDE_ENABLED` as a public opt-in; its logic is founder-account gated.
- The production project-edit route wires to `claude-spending-ledger.js`, which uses the PostgreSQL job-store pool for account-scoped reservations, usage/spend settlement, and run records. It serializes account reservations with a row lock and enforces a cumulative `$1` ceiling plus request-rate limits of 20 per hour and 60 per day.
- A separate filesystem-based session budget module is also present in the production source tree. It is not the ledger wired into the project-edit route described above; do not describe that route as using filesystem-only spending accounting.
- Railway's read-only variable listing confirms the four founder-gate variable names are present, but returns names only and redacts values. Their current values were not inspected. The founder reports that one real Claude-powered video reorder succeeded in the live editor. That is evidence for one successful request at the time of that test, not proof of current gate values or broad agent acceptance.
- General public Claude access is not enabled by the project route: the route is explicitly founder-account gated. No Claude or Gemini call was made during this documentation task.

## Verified, incomplete, and intended capabilities

### Verified live observations

- One real Claude-powered video reorder worked in the live editor, as reported by the founder. No broader set of language, multi-operation, contextual-follow-up, or creative-quality requests is inferred from that result.
- The NIVEA portrait fullscreen scaling issue was visually verified as fixed in Arc by the founder. This is a specific rendering observation, not a general visual-quality pass.
- The production web deployment at the baseline above succeeded, and GitHub reports successful Vercel and Railway checks.

### Implemented, but not broadly accepted here

- Project-scoped editing tools for some trim, sequencing, undo, and text-layer changes; the existing legacy job pipeline; local HyperFrames composition/render paths; and bundled typography assets.
- The repository contains automated tests and prior local render evidence for selected operations. They do not establish authentic Claude understanding across arbitrary instructions, complete user-journey acceptance, or publishable quality for all UGC footage.

### Upcoming or unverified

- **Next priority: professional agentic typography.** Creators should be able to request and revise polished, timed, independently styled typography through the same central agent, with actual preview/render verification, undo, and persistence. Existing basic text-layer tools are not equivalent to this acceptance.
- Broader agentic creative editing remains upcoming: open-ended video understanding and coordinated decisions across cuts, transitions, colour, audio, captions, effects, compositing, and typography are not generally accepted by one reorder result.
- End-to-end acceptance of saved-project preview/export parity, representative mobile projects, and publishable quality across source formats remains unestablished by this review.
- The current production values for founder gates were not readable through the connected Railway OAuth view; only variable names were available. The founder's reported live success is retained as an observation, not used to claim the gates remain active now.

### Intended product capabilities, not claimed complete

The long-term product is one agent that interprets creator intent and coordinates video understanding, creative cuts, trimming, sequencing, transitions, colour grading, audio, captions, typography, effects, and compositing as a coherent edit. This is the product direction; it is not a statement that these capabilities are all implemented, available to every account, or verified at publishable quality.

## Architecture and operating constraints

- Product direction is one coherent agent coordinating extensible editing capabilities. Deterministic validators and renderers provide safe execution; hardcoded phrase matching is not a substitute for language understanding.
- The durable job workflow and the browser-local `/editor` project workflow have different persistence and execution contracts. Preserve that distinction.
- Preserve authentication, project ownership, original media, private storage, upload limits, customer data, server-side credentials, and spending controls.
- Do not enable inference, change Railway configuration, migrate databases, push, or deploy without explicit authorization and verified safeguards.
- For established job architecture, see `CLIPONAUT_ENGINEERING.md`; for production acceptance process, see `PRODUCTION_TESTS.md`. Recheck older roadmap claims in `PHASES.md` against current production evidence.
