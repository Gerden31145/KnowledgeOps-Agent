WITH execution_rows AS (
  SELECT
    g.user_id,
    COALESCE(r.finished_at, r.queued_at) AS occurred_at,
    COALESCE(r.app_version, 'UNKNOWN') AS release,
    'PLAN_GENERATION'::text AS operation,
    r.model_name,
    COALESCE(r.model_accounting->'pricing'->>'currency', r.pricing_snapshot->>'currency', 'UNKNOWN') AS currency,
    r.model_accounting,
    r.status::text AS status
  FROM plan_generation_runs r
  JOIN learning_goals g ON g.id = r.goal_id
  WHERE g.user_id = ANY ($1::uuid[])
  UNION ALL
  SELECT g.user_id, COALESCE(r.finished_at, r.queued_at), COALESCE(r.app_version, 'UNKNOWN'),
    'COURSE_GENERATION', r.model_name,
    COALESCE(r.model_accounting->'pricing'->>'currency', r.pricing_snapshot->>'currency', 'UNKNOWN'),
    r.model_accounting, r.status::text
  FROM course_generation_runs r
  JOIN courses c ON c.id = r.course_id
  JOIN tasks t ON t.id = c.task_id
  JOIN stages s ON s.id = t.stage_id
  JOIN plans p ON p.id = s.plan_id
  JOIN learning_goals g ON g.id = p.goal_id
  WHERE g.user_id = ANY ($1::uuid[])
  UNION ALL
  SELECT q.user_id, COALESCE(q.completed_at, q.created_at), COALESCE(q.app_version, 'UNKNOWN'),
    'COURSE_QUESTION', q.model_name,
    COALESCE(q.model_accounting->'pricing'->>'currency', q.pricing_snapshot->>'currency', 'UNKNOWN'),
    q.model_accounting, q.status::text
  FROM course_questions q
  WHERE q.user_id = ANY ($1::uuid[])
  UNION ALL
  SELECT x.user_id, COALESCE(x.completed_at, x.created_at), COALESCE(x.app_version, 'UNKNOWN'),
    'COURSE_EXERCISE', x.model_name,
    COALESCE(x.model_accounting->'pricing'->>'currency', x.pricing_snapshot->>'currency', 'UNKNOWN'),
    x.model_accounting,
    CASE WHEN x.status = 'SUCCEEDED' AND x.report->'followUp' = 'null'::jsonb
      THEN 'FAILED' ELSE x.status::text END
  FROM course_exercise_submissions x
  WHERE x.user_id = ANY ($1::uuid[])
    -- 仅统计启动过点评的提交，兼容没有用量账本的历史报告。
    AND (x.model_accounting IS NOT NULL OR (
      x.status IN ('SUCCEEDED', 'FAILED') AND x.report->'followUp' IS DISTINCT FROM 'null'::jsonb
    ))
  UNION ALL
  SELECT g.user_id, COALESCE(r.finished_at, r.queued_at), 'UNKNOWN',
    CASE r.kind WHEN 'NOTE_VERIFICATION' THEN 'NOTE_VERIFICATION' ELSE 'ANSWER_VERIFICATION' END,
    COALESCE(e.configuration->'model'->>'modelName', 'UNKNOWN'),
    COALESCE(e.configuration->'budget'->'pricing'->>'currency', 'UNKNOWN'),
    jsonb_build_object(
      'usage', CASE WHEN jsonb_typeof(e.accounting->'attempts') = 'array' THEN (
        SELECT CASE WHEN COUNT(*) FILTER (WHERE jsonb_typeof(attempt->'usage') = 'object') = 0 THEN NULL
          ELSE jsonb_build_object(
            'inputTokens', SUM((attempt->'usage'->>'inputTokens')::numeric)
              FILTER (WHERE jsonb_typeof(attempt->'usage'->'inputTokens') = 'number'),
            'outputTokens', SUM((attempt->'usage'->>'outputTokens')::numeric)
              FILTER (WHERE jsonb_typeof(attempt->'usage'->'outputTokens') = 'number'),
            'totalTokens', SUM((attempt->'usage'->>'totalTokens')::numeric)
              FILTER (WHERE jsonb_typeof(attempt->'usage'->'totalTokens') = 'number')
          ) END
        FROM jsonb_array_elements(e.accounting->'attempts') attempt
      ) END,
      'costMicrounits', CASE WHEN jsonb_typeof(e.accounting->'knownCostMicrounits') = 'number'
        THEN (e.accounting->'knownCostMicrounits')::numeric END,
      'usageComplete', CASE WHEN jsonb_typeof(e.accounting->'usageComplete') = 'boolean'
        THEN (e.accounting->'usageComplete')::boolean ELSE false END
    ),
    r.status::text
  FROM agent_runs r
  JOIN note_verification_executions e ON e.run_id = r.id
  JOIN tasks t ON t.id = r.task_id
  JOIN stages s ON s.id = t.stage_id
  JOIN plans p ON p.id = s.plan_id
  JOIN learning_goals g ON g.id = p.goal_id
  WHERE g.user_id = ANY ($1::uuid[])
), normalized AS (
  SELECT
    er.*,
    CASE WHEN jsonb_typeof(model_accounting->'usage'->'inputTokens') = 'number'
      THEN (model_accounting->'usage'->>'inputTokens')::numeric END AS input_tokens,
    CASE WHEN jsonb_typeof(model_accounting->'usage'->'outputTokens') = 'number'
      THEN (model_accounting->'usage'->>'outputTokens')::numeric END AS output_tokens,
    CASE WHEN jsonb_typeof(model_accounting->'usage'->'totalTokens') = 'number'
      THEN (model_accounting->'usage'->>'totalTokens')::numeric END AS total_tokens,
    CASE WHEN jsonb_typeof(model_accounting->'costMicrounits') = 'number'
      THEN (model_accounting->'costMicrounits')::numeric END AS cost_microunits,
    CASE WHEN jsonb_typeof(model_accounting->'usageComplete') = 'boolean'
      THEN (model_accounting->'usageComplete')::boolean ELSE false END AS usage_complete
  FROM execution_rows er
  WHERE ($2::timestamptz IS NULL OR occurred_at >= $2)
    AND ($3::timestamptz IS NULL OR occurred_at < $3)
), daily AS (
  SELECT
    (n.occurred_at AT TIME ZONE u.timezone)::date AS local_date,
    n.release,
    n.operation,
    n.model_name,
    n.currency,
    COUNT(*) AS run_count,
    COUNT(*) FILTER (WHERE n.status = 'SUCCEEDED') AS success_count,
    COUNT(*) FILTER (WHERE n.status IN ('FAILED', 'TIMED_OUT', 'CANCELLED')) AS failure_count,
    SUM(n.input_tokens) AS input_tokens,
    SUM(n.output_tokens) AS output_tokens,
    SUM(n.total_tokens) AS total_tokens,
    SUM(n.cost_microunits) AS known_cost_microunits,
    COUNT(*) FILTER (WHERE NOT n.usage_complete OR n.total_tokens IS NULL) AS incomplete_usage_count,
    COUNT(*) FILTER (WHERE n.total_tokens IS NULL) AS unknown_usage_count
  FROM normalized n
  JOIN users u ON u.id = n.user_id
  GROUP BY (n.occurred_at AT TIME ZONE u.timezone)::date, n.release, n.operation, n.model_name, n.currency
)
SELECT
  local_date::text AS "localDate",
  release,
  operation,
  model_name AS "modelName",
  currency,
  run_count AS "runCount",
  success_count AS "successCount",
  failure_count AS "failureCount",
  input_tokens AS "inputTokens",
  output_tokens AS "outputTokens",
  total_tokens AS "totalTokens",
  known_cost_microunits AS "knownCostMicrounits",
  incomplete_usage_count AS "incompleteUsageCount",
  unknown_usage_count AS "unknownUsageCount",
  'ESTIMATED_FROM_SNAPSHOTS_NOT_A_COMPLETE_INVOICE'::text AS "costCompleteness"
FROM daily
ORDER BY local_date, release, operation, model_name, currency
