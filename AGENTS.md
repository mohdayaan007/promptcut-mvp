# Cliponaut Agent Guide

These repository instructions apply to product, design-engineering, agent, media, and release work. Keep this guide aligned with the product's actual architecture and preserve existing user work.

## Product identity

Cliponaut is an **Agentic Video Editor for UGC Creators**. It is not a hardcoded natural-language command parser or a set of isolated editing demos.

The intended product is one coherent editing agent that understands creator intent, inspects the current project and available footage, makes creative decisions, selects validated tools, executes edits, inspects the result, and revises when needed. Its extensible capabilities include typography, creative cuts, trimming, sequencing, transitions, colour grading, audio, captions, effects, compositing, video understanding, and future editing tools. One request may require several capabilities together.

## Creative intelligence

### Natural-language flexibility and graceful limitations

- Never reject a creator's instruction simply because its wording is unfamiliar, unconventional, vague or absent from examples.
- The central AI agent must dynamically interpret intent using the conversation, footage, timeline and existing project context.
- Support open-ended creative directions and coordinate multiple editing tools when necessary.
- Do not introduce hardcoded natural-language command matching or force creators to use specific prompt formats.
- If a request is ambiguous, make a reasonable interpretation when safe; ask a focused question only when necessary.
- If a capability is unsupported, explain the specific limitation, attempt a useful supported alternative when authorized, or offer one to the creator.
- Refuse unsafe or unauthorized operations when required. Never bypass ownership, spending or other safety safeguards.
- Never claim success unless the requested edit was actually executed and verified.

Apply these principles to the entire agentic video editor, not only to typography or another individual capability. Deterministic tools are for safe execution; they must not become a substitute language interpreter.

- Preserve conversational context, stable source and layer identities, and prior edits. Prefer non-destructive revisions.
- Keep one coherent project-scoped agent coordinating the available validated capabilities. Do not create separate capability chatbots or isolated phrase interpreters.

## Existing architecture to preserve

The repository contains two related editing paths. Inspect the relevant one before changing it; do not assume that browser-local editing and durable jobs share persistence or execution semantics.

- The established job path is browser / Next.js → private direct upload → PostgreSQL job → Railway worker → media validation and planning → validated edit plan → FFmpeg execution → private output storage → controlled result access. A queued job must remain independent of the browser session.
- The `/editor` path has a three-column conversational workspace, browser-local project/media persistence, stable source identities, validated editing tools, and a HyperFrames preview/render integration. Verify the current implementation and its deployment status instead of assuming every working-tree change is live.
- The central project-scoped agent and its validated tools are the extension point for conversational editing. Keep credentials server-side and keep project ownership checks at the trusted server boundary.
- The legacy job undo is browser-local Current/Previous successful state, not database-backed history. Do not conflate it with project editing history or promise redo/version-tree behavior unless those are implemented.

Useful references, which may describe older phases and must be checked against current code and evidence:

- `CLIPONAUT_ENGINEERING.md` — established application and job architecture.
- `PHASES.md` — historical roadmap and phase claims.
- `PRODUCTION_TESTS.md` — production acceptance process and safety rules.
- `docs/CLIPONAUT_STATE.md` — current implementation and verification snapshot.

## Quality standard

The target is genuinely publishable UGC video quality: 9/10–10/10. Feature availability is not evidence of creative quality.

When a change affects editing output, verify the whole applicable path: creator request and current project context → agent decision/tool selection → validated project change → actual application preview → rendered/exported output. Inspect real pixels or decoded frames at meaningful timestamps, including edit boundaries; check source identity, aspect ratio, crop, title timing, animation, audio continuity/sync, playback and seeking as applicable. Compare preview and export when both paths exist. Use real representative media where possible and record the source, frames/times, result and limitations. Lint, unit tests, generated HTML, and successful builds are necessary evidence for their scope, but never visual acceptance by themselves. Clearly label simulated provider responses and deterministic fallback behavior; neither proves authentic model interpretation.

## Development workflow

For each task:

1. Work toward one clear objective and inspect existing code, contracts, tests, worktree state, and relevant instructions first.
2. Reuse the existing implementation and central agent/tool boundary before adding systems.
3. Trace the complete relevant pipeline and fix evidenced root causes rather than repeating symptom-level changes.
4. Implement the requested behavior end-to-end and resolve recoverable local test obstacles.
5. Run focused tests, syntax/lint/build checks as appropriate; inspect real browser or rendered output where the change affects users' visual or audio experience.
6. Prepare a clean, reviewable candidate and state exact limitations. Do not call simulated model behavior authentic language understanding.
7. Keep production deployment separate from implementation. Obtain the required explicit approval before production changes.

Avoid unnecessary Terminal commands, duplicate investigations, premature HOLD reports, and repeated setup cycles. Do not start adjacent features before the stated objective is complete.

## Safety

- Preserve authentication, project ownership, customer data, original media, private storage, and existing production behavior.
- Never expose credentials, access tokens, signed URLs, provider payloads, private object keys, or private media in client responses or logs.
- Never make paid model requests, run database migrations, push, or deploy without the required explicit authorization.
- Do not weaken spending ceilings, rate limits, ownership validation, upload validation, or other safety controls to speed development.
- Preserve worker concurrency and job recovery behavior unless the task explicitly authorizes a reviewed change.
- Do not reset, discard, or overwrite unrelated work. Do not modify generated or user-owned files outside the requested scope.

## Repository map

- `src/app/page.js` — established job-oriented workspace.
- `src/app/editor/page.js` and `src/components/cliponaut/ConversationalEditor.js` — conversational editor interface.
- `src/app/api/conversational-editor/` — project creation and editing routes.
- `src/lib/editor-core/` — plans, validation, agent tools, conversation state, typography, and editing logic.
- `src/lib/client/conversational-project-store.js` — browser IndexedDB project and media persistence.
- `src/lib/hyperframes/` — HyperFrames project, preview, and render integration.
- `src/lib/jobs/` and `scripts/cliponaut-worker.js` — durable jobs, storage, and background worker.
- `tests/` — automated unit, integration, and acceptance contracts; read each test's setup before relying on its claim.

Useful checks when relevant:

```bash
npm run test:jobs
npm run lint
npm run build
```

Full media processing may require local `ffmpeg`, `ffprobe`, and server-side environment configuration. Never commit environment values or production credentials.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
