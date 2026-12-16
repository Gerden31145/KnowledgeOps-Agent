WITH run_rows AS (
  SELECT
    g.user_id,
    p.id AS plan_id,
    NULL::uuid AS task_id,
    r.id AS run_id,
    'PLAN_GENERATION'::text AS run_type,
    r.status::text,
    r.error_code,
    r.model_catalog_id,
    r.model_name,
    r.app_version,
    r.queued_at,
    r.started_at,
    r.finished_at
  FROM plan_generation_runs r
  JOIN learning_goals g ON g.id = r.goal_id
  LEFT JOIN plans p ON p.generation_run_id = r.id
  WHERE g.user_id = ANY ($1::uuid[])
    AND ($2::timestamptz IS NULL OR r.queued_at >= $2)
    AND ($3::timestamptz IS NULL OR r.queued_at < $3)
  UNION ALL
  SELECT
    g.user_id,
    p.id,
    t.id,
    r.id,
    'COURSE_GENERATION',
    r.status::text,
    r.error_code,
    r.model_catalog_id,
    r.model_name,
    r.app_version,
    r.queued_at,
    r.started_at,
    r.finished_at
  FROM course_generation_runs r
  JOIN courses c ON c.id = r.course_id
  JOIN tasks t ON t.id = c.task_id
  JOIN stages s ON s.id = t.stage_id
  JOIN plans p ON p.id = s.plan_id
  JOIN learning_goals g ON g.id = p.goal_id
  WHERE g.user_id = ANY ($1::uuid[])
    AND ($2::timestamptz IS NULL OR r.queued_at >= $2)
    AND ($3::timestamptz IS NULL OR r.queued_at < $3)
), durations AS (
  SELECT
    rr.*,
    CASE WHEN started_at IS NOT NULL
      THEN FLOOR(EXTRACT(EPOCH FROM (started_at - queued_at)) * 1000)::bigint END AS queue_ms,
    CASE WHEN started_at IS NOT NULL AND finished_at IS NOT NULL
      THEN FLOOR(EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)::bigint END AS execution_ms,
    CASE WHEN finished_at IS NOT NULL
      THEN FLOOR(EXTRACT(EPOCH FROM (finished_at - queued_at)) * 1000)::bigint END AS total_ms
  FROM run_rows rr
), detail AS (
  SELECT
    d.*,
    CASE
      WHEN status = 'TIMED_OUT' OR error_code = 'RUN_DEADLINE_EXCEEDED' THEN 'TIMEOUT'
      WHEN error_code ILIKE '%UPSTREAM%' OR error_code ILIKE '%UNAVAILABLE%'
        OR error_code IN ('MODEL_EXECUTION_ERROR', 'INTERNAL_ERROR') THEN 'UPSTREAM'
      WHEN error_code ILIKE '%OUTPUT%' THEN 'OUTPUT'
      WHEN error_code ILIKE '%CONFIG%' OR error_code ILIKE '%NOT_CONFIGURED%' THEN 'CONFIGURATION'
      WHEN error_code ILIKE '%ABORT%' OR error_code ILIKE '%CANCEL%' THEN 'ABORTED'
      WHEN error_code IS NOT NULL THEN 'OTHER'
      ELSE NULL
    END AS error_class
  FROM durations d
), summary AS (
  SELECT d.run_type, d.total_ms, d.status
  FROM durations d
  UNION ALL
  SELECT 'ALL', d.total_ms, d.status
  FROM durations d
), aggregated AS (
  SELECT
    run_type,
    COUNT(*) AS sample_count,
    COUNT(total_ms) AS completed_sample_count,
    COUNT(*) FILTER (WHERE status IN ('FAILED', 'TIMED_OUT')) AS failed_run_count,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms) AS p50_total_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms) AS p95_total_ms,
    MAX(total_ms) AS max_total_ms
  FROM summary
  GROUP BY run_type
)
SELECT
  'RUN'::text AS "recordType",
  user_id::text AS "userId",
  plan_id::text AS "planId",
  task_id::text AS "taskId",
  run_id::text AS "runId",
  run_type AS "runType",
  status,
  error_code AS "errorCode",
  error_class AS "errorClass",
  model_catalog_id AS "modelCatalogId",
  model_name AS "modelName",
  COALESCE(app_version, 'UNKNOWN') AS "release",
  queued_at AS "queuedAt",
  started_at AS "startedAt",
  finished_at AS "finishedAt",
  queue_ms AS "queueMs",
  execution_ms AS "executionMs",
  total_ms AS "totalMs",
  NULL::bigint AS "sampleCount",
  NULL::bigint AS "completedSampleCount",
  NULL::bigint AS "failedRunCount",
  NULL::double precision AS "p50TotalMs",
  NULL::double precision AS "p95TotalMs",
  NULL::bigint AS "maxTotalMs"
FROM detail
UNION ALL
SELECT
  'SUMMARY', NULL, NULL, NULL, NULL, run_type, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL,
  sample_count, completed_sample_count, failed_run_count,
  p50_total_ms, p95_total_ms, max_total_ms
FROM aggregated
ORDER BY "recordType" DESC, "runType", "queuedAt" NULLS FIRST, "runId" NULLS FIRST
