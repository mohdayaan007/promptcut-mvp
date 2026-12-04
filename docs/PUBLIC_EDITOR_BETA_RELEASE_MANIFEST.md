# Public Editor Beta Release Manifest

## Candidate identity

- Base: `baca7852548829a9e5f23b2a72a7d121bb33e706` (production rollback revision, 2026-11-18).
- Branch: `release/public-beta-20261204` in the isolated local release repository.
- Intended service: Railway `mellow-mindfulness` / `production` / `promptcut-mvp` (`02916644-e59d-4cde-a519-14f571206894`), domain `cliponaut.com`.
- Not included: any push, Railway setting change, deployment, worker update, database migration execution, API credential, local video, private receipt, temporary fixture, or experimental render script.

## Exact committed path set

This is the complete changed-file allowlist for the isolated candidate. The editor imports and unchanged production files remain at the base revision.

- `docs/PUBLIC_EDITOR_BETA_RELEASE_MANIFEST.md`
- `licenses/BodoniModa-OFL.txt`
- `licenses/DMSans-OFL.txt`
- `licenses/InstrumentSerif-OFL.txt`
- `licenses/Inter-OFL.txt`
- `licenses/JetBrainsMono-OFL.txt`
- `licenses/LibreBaskerville-OFL.txt`
- `licenses/Manrope-OFL.txt`
- `licenses/PlayfairDisplay-OFL.txt`
- `licenses/SpaceGrotesk-OFL.txt`
- `licenses/anton-OFL.txt`
- `licenses/archivo-OFL.txt`
- `licenses/bebasneue-OFL.txt`
- `licenses/caveat-OFL.txt`
- `licenses/cormorantgaramond-OFL.txt`
- `licenses/dancingscript-OFL.txt`
- `licenses/dmserifdisplay-OFL.txt`
- `licenses/oswald-OFL.txt`
- `licenses/outfit-OFL.txt`
- `licenses/plusjakartasans-OFL.txt`
- `licenses/poppins-OFL.txt`
- `licenses/sora-OFL.txt`
- `package-lock.json`
- `package.json`
- `public/fonts/Anton-Regular.ttf`
- `public/fonts/Archivo-Variable.ttf`
- `public/fonts/BebasNeue-Regular.ttf`
- `public/fonts/BodoniModa-Variable.ttf`
- `public/fonts/Caveat-Variable.ttf`
- `public/fonts/CormorantGaramond-Variable.ttf`
- `public/fonts/DMSans-Variable.ttf`
- `public/fonts/DMSerifDisplay-Regular.ttf`
- `public/fonts/DancingScript-Variable.ttf`
- `public/fonts/LibreBaskerville-Variable.ttf`
- `public/fonts/Manrope-Variable.ttf`
- `public/fonts/Oswald-Variable.ttf`
- `public/fonts/Outfit-Variable.ttf`
- `public/fonts/PlayfairDisplay-Variable.ttf`
- `public/fonts/PlusJakartaSans-Variable.ttf`
- `public/fonts/Poppins-Bold.ttf`
- `public/fonts/Poppins-Regular.ttf`
- `public/fonts/Sora-Variable.ttf`
- `public/fonts/SpaceGrotesk-Variable.ttf`
- `src/app/api/conversational-editor/edit/route.js`
- `src/app/api/conversational-editor/projects/route.js`
- `src/app/editor/page.js`
- `src/app/globals.css`
- `src/components/cliponaut/AppHeader.js`
- `src/components/cliponaut/ConversationalEditor.js`
- `src/lib/client/conversational-project-store.js`
- `src/lib/client/video-selection.js`
- `src/lib/editor-core/claude-editing-agent.js`
- `src/lib/editor-core/claude-session-budget.js`
- `src/lib/editor-core/conversation-state.js`
- `src/lib/editor-core/conversational-agent-tools.js`
- `src/lib/editor-core/conversational-edit.js`
- `src/lib/editor-core/conversational-project-identity.js`
- `src/lib/editor-core/plan-validator.js`
- `src/lib/hyperframes/player-layout.js`
- `src/lib/title-config.js`
- `src/lib/typography/font-preview.js`
- `tests/claude-session-budget.test.js`
- `tests/conversational-agent-integration.test.js`
- `tests/conversational-edit.test.js`
- `tests/conversational-editor-route.test.js`
- `tests/conversational-project-identity.test.js`
- `tests/google-font-catalog.test.js`
- `tests/video-selection.test.js`

## Review decisions

- Includes `/editor`, its browser-local project store, authenticated server identity and editing endpoints, upload validation, the current editor preview, and only the title-font assets used by the existing editor catalog.
- `package.json` adds only `@hyperframes/core` and `@hyperframes/player`, which the current preview imports. Existing build/start scripts remain unchanged. No `next.config.mjs` change was needed for the build.
- `src/lib/editor-core/conversation-state.js` contains only the sequence-range and whole-clip reordering helpers required by this editor; the unrelated deterministic reorder parser and revision-continuity hook were excluded.
- `src/lib/editor-core/plan-validator.js` contains only the bounded title-layer fields needed by the current editor (stable ID, alignment, safe vertical offset, and letter spacing); unrelated narration and HyperFrames plan additions were excluded.
- The expanded font catalog is retained because the editor preview uses locally bundled font files. Its corresponding OFL notices are included.
- Reviewed but left at production base: legacy homepage experiment (`src/app/page.js`), legacy upload/account/billing APIs, local-only HTTP OAuth exceptions (`src/lib/checkout-origin.js`, `src/lib/customer-auth.js`), HyperFrames database/project authoring and associated migration changes (`src/lib/jobs/job-store.js`, `src/lib/jobs/storage.js`, `src/lib/jobs/job-config.js`, `src/lib/hyperframes/*`, `/api/hyperframes/*`), worker source, rendering/planner experiments, unrelated scripts, fixtures and docs.
- `scripts/migrate-jobs.js` and `src/lib/jobs/job-store.js` are unchanged from the base; the release adds no schema DDL. Railway's existing `npm run migrate:jobs` pre-deploy hook remains configured and was inspected, not run.
- Existing account, billing, upload and worker routes remain in the build at the base revision. Railway's worker stays pinned to `baca785`.

## Rollback and production impact

The known-good Railway deployment is `0e091da7-80d7-4f2c-9dba-a51390488129`, commit `baca785`, and is marked rollback-capable. A future approved release must target only `promptcut-mvp`; do not change the worker source or its volume. A code rollback does not reverse any future migration, though this candidate introduces none.

The candidate does not add Railway services, replicas, volumes, or external provider spend. Runtime and build consumption would use the existing web service allocation.
