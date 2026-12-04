# Public beta editor entry hotfix

- Base: `c1d6ffe695c44d872d9849b91fc8477fd5dd4397`
- Target: existing Railway web service `promptcut-mvp`; no deployment performed.
- Worker, database schema, customer media, account records, billing routes and historical legacy editor are unchanged.

## Changes

- `/editor` now offers the existing Google sign-in flow in place after a signed-out project start. The selected `File` objects remain in editor state and project creation resumes only after the server creates a valid identity.
- The account page accepts a same-origin `returnTo` path; the shared Account link points to `/account?returnTo=/editor`.
- The legacy homepage's empty-state Upload Video button now opens `/editor`, and its prominent Start editing link also opens `/editor`. Existing legacy workspace and saved job routes remain available.

## Verification

- Focused editor-entry, project identity, edit-route, auth and editor-access tests pass.
- Targeted ESLint, syntax check, `git diff --check` and production build pass. The build reports the existing dynamic-filesystem tracing warnings in Claude budget and title-renderer modules.
- Local Chromium verified the homepage Upload Video navigation to `/editor`, header Account navigation to `/account?returnTo=%2Feditor`, and account page render.
- Full upload and authenticated continuation were not verified locally: Chrome's file-upload bridge requires its existing “Allow access to file URLs” permission, which is disabled, and this isolated runtime has no Google OAuth client ID or session database configuration. No browser permission or authentication settings were changed.

## Rollback

Revert the web service to `c1d6ffe695c44d872d9849b91fc8477fd5dd4397`. This hotfix adds no database migration and does not change the worker deployment.
