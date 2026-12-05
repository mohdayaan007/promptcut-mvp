-- REVIEW ONLY. Apply only after a separate founder-approved migration plan.
-- This is deliberately not imported by `migrate:jobs` and has not been run.

CREATE TABLE IF NOT EXISTS claude_spend_accounts (
  subscriber_id UUID PRIMARY KEY REFERENCES subscriber_identities(id),
  ceiling_micros BIGINT NOT NULL DEFAULT 1000000 CHECK (ceiling_micros BETWEEN 1 AND 1000000),
  spent_micros BIGINT NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cache_read_input_tokens >= 0),
  cache_creation_input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cache_creation_input_tokens >= 0),
  hour_window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  hour_request_count INTEGER NOT NULL DEFAULT 0 CHECK (hour_request_count >= 0),
  day_window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day_request_count INTEGER NOT NULL DEFAULT 0 CHECK (day_request_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS claude_spend_reservations (
  id UUID PRIMARY KEY,
  subscriber_id UUID NOT NULL REFERENCES claude_spend_accounts(subscriber_id),
  project_id UUID NOT NULL,
  run_id UUID NOT NULL,
  model TEXT NOT NULL,
  reserved_micros BIGINT NOT NULL CHECK (reserved_micros > 0),
  actual_cost_micros BIGINT CHECK (actual_cost_micros IS NULL OR actual_cost_micros >= 0),
  input_tokens BIGINT CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens BIGINT CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cache_read_input_tokens BIGINT CHECK (cache_read_input_tokens IS NULL OR cache_read_input_tokens >= 0),
  cache_creation_input_tokens BIGINT CHECK (cache_creation_input_tokens IS NULL OR cache_creation_input_tokens >= 0),
  successful_edit_operations JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(successful_edit_operations) = 'array'),
  state TEXT NOT NULL CHECK (state IN ('reserved','settled','held')),
  failure_code TEXT CHECK (failure_code IS NULL OR failure_code IN ('provider_failure','invalid_response','invalid_usage','settlement_failure')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS claude_spend_reservations_owner_pending_idx
  ON claude_spend_reservations (subscriber_id, state, created_at);
CREATE INDEX IF NOT EXISTS claude_spend_reservations_run_idx
  ON claude_spend_reservations (subscriber_id, run_id, project_id);
