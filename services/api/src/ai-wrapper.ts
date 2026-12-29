import type { DatabaseSync } from 'node:sqlite';
import { uid } from './db.js';

export type ModelRole = 'intake_rules' | 'layout_structure' | 'scoring_chat';

const ROLE_TO_MODEL: Record<ModelRole, { model: string; inputRatePaisePer1k: number; outputRatePaisePer1k: number }> = {
  intake_rules: { model: 'claude-3-5-haiku', inputRatePaisePer1k: 8, outputRatePaisePer1k: 40 },
  layout_structure: { model: 'claude-opus-4', inputRatePaisePer1k: 120, outputRatePaisePer1k: 600 },
  scoring_chat: { model: 'claude-sonnet-4', inputRatePaisePer1k: 25, outputRatePaisePer1k: 125 },
};

export interface AiCallResult<T> {
  data: T;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_paise: number;
}

/**
 * Model-agnostic AI wrapper: every model invocation routes through here
 * and logs tokens + cost per project to usage_events.
 * Note: Quantities and prices are NEVER computed by a model.
 */
export function invokeModel<T>(
  db: DatabaseSync,
  params: {
    accountId: string;
    projectId?: string | null;
    role: ModelRole;
    eventType: string;
    inputTokens: number;
    outputTokens: number;
    execute: () => T;
  }
): AiCallResult<T> {
  const cfg = ROLE_TO_MODEL[params.role];
  const data = params.execute();
  const costPaise = Math.max(
    1,
    Math.round(
      (params.inputTokens / 1000) * cfg.inputRatePaisePer1k +
        (params.outputTokens / 1000) * cfg.outputRatePaisePer1k
    )
  );

  db.prepare(
    `INSERT INTO usage_events (id, account_id, project_id, event_type, model_name, input_tokens, output_tokens, cost_paise, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid('use'),
    params.accountId,
    params.projectId ?? null,
    params.eventType,
    cfg.model,
    params.inputTokens,
    params.outputTokens,
    costPaise,
    new Date().toISOString()
  );

  return {
    data,
    model: cfg.model,
    input_tokens: params.inputTokens,
    output_tokens: params.outputTokens,
    cost_paise: costPaise,
  };
}
