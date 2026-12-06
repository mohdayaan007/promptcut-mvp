---
name: cliponaut-video-editing
description: Use when implementing, reviewing, or verifying Cliponaut's agentic video-editing capabilities, including project context, tools, timelines, typography, audio, composition, preview, or export.
---

# Cliponaut Video Editing

Follow the repository's root `AGENTS.md`. This skill gives a practical feature workflow for Cliponaut's single, extensible editing agent.

## Workflow

1. **Start from creator intent.** Interpret unfamiliar wording dynamically using the conversation, footage, timeline, and project state. Support precise instructions and open-ended direction; never require example phrases or a fixed prompt format. Make a safe, reasonable interpretation when possible and ask a focused question only when needed.
2. **Extend the central agent.** Reuse its project context, conversation history, validated tool boundary, and editing engine. Let the agent select and coordinate supported tools; keep execution deterministic and validated. Do not replace understanding with phrase matching or create a capability-specific chatbot.
3. **Preserve safe editing state.** Keep source and layer identities stable, preserve previous edits, and support non-destructive revisions and undo where implemented. If a requested capability is unsupported, state the specific limitation and offer or apply a useful supported alternative when authorized. Never bypass ownership, spending, or other safeguards, and never claim an edit succeeded unless it was executed and verified.
4. **Compose for real viewing.** Check aspect ratio, intentional crop, title timing and placement, readability, pacing, transitions, captions, audio continuity, and subject visibility as relevant. Reuse licensed assets and established render contracts.
5. **Verify end to end.** Test the creator request through project context, agent tool selection, validated project change, actual browser preview, and rendered/exported output where available. Inspect real frames at meaningful timestamps and check playback, seeking, boundaries, audio, and preview/export parity as relevant. Distinguish deterministic tests, simulated agent calls, and authentic provider inference. Do not make paid calls without explicit authorization.
6. **Report honestly and prepare safely.** Record what was verified and what remains incomplete; prepare a minimal reviewable candidate. Production changes require separate approval.

## Creative typography layout

- Treat the safe frame as part of the edit: establish hierarchy before increasing type size, keep brand words and other short intentional units intact, and use deliberate word-boundary wrapping for longer copy.
- Preserve creator-authored line breaks, mixed-font runs, colours, tracking, timing, and run identities. Automatic fitting may adjust rendered scale within bounded layout rules, but must not rewrite the saved title or flatten its hierarchy.
- Use contrast appropriate to the footage and placement: protect readability without turning elegant titles into generic caption boxes, and leave room for the subject, platform UI, and other overlapping layers.
- Pair display and supporting fonts intentionally, use line spacing to clarify hierarchy, and avoid decorative styling that competes with the footage.
- Preview and export must consume the same title-layout contract. Inspect both at meaningful timestamps, including partially revealed characters/words and multi-line copy; browser-only wrapping or effects are not accepted as video-editing behavior.
