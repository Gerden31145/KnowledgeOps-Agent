WITH selected_users AS (
  SELECT id, timezone FROM users WHERE id = ANY ($1::uuid[])
), day_zero AS (
  SELECT DISTINCT ON (g.user_id)
    g.user_id,
    (p.confirmed_at AT TIME ZONE u.timezone)::date AS local_date
  FROM learning_goals g
  JOIN plans p ON p.goal_id = g.id AND p.confirmed_at IS NOT NULL
  JOIN selected_users u ON u.id = g.user_id
  ORDER BY g.user_id, p.created_at, p.id
), activity AS (
  SELECT
    pe.user_id,
    u.timezone,
    (pe.occurred_at AT TIME ZONE u.timezone)::date AS local_date,
    pe.plan_id,
    pe.task_id,
    pe.event_name,
    pe.occurred_at
  FROM product_events pe
  JOIN selected_users u ON u.id = pe.user_id
  WHERE pe.user_id = ANY ($1::uuid[])
    AND pe.event_name IN ('course_content_viewed', 'exercise_submitted', 'course_passed')
    AND ($2::timestamptz IS NULL OR pe.occurred_at >= $2)
    AND ($3::timestamptz IS NULL OR pe.occurred_at < $3)
), daily AS (
  SELECT
    a.user_id,
    a.timezone,
    a.local_date,
    a.plan_id,
    a.task_id,
    COUNT(*) AS event_count,
    ARRAY_AGG(DISTINCT a.event_name ORDER BY a.event_name) AS event_types,
    MIN(a.occurred_at) AS first_learning_at,
    MAX(a.occurred_at) AS last_learning_at,
    dz.local_date AS day_zero,
    a.local_date - dz.local_date AS day_index
  FROM activity a
  LEFT JOIN day_zero dz ON dz.user_id = a.user_id
  GROUP BY a.user_id, a.timezone, a.local_date, a.plan_id, a.task_id, dz.local_date
), user_summary AS (
  SELECT
    u.id AS user_id,
    u.timezone,
    dz.local_date AS day_zero,
    COUNT(d.local_date) FILTER (WHERE d.day_index BETWEEN 2 AND 6) AS day_2_6_active_rows,
    COUNT(DISTINCT d.local_date) FILTER (WHERE d.day_index BETWEEN 2 AND 6) AS day_2_6_active_days,
    MIN(d.first_learning_at) FILTER (WHERE d.day_index BETWEEN 2 AND 6) AS first_day_2_6_learning_at,
    MAX(d.last_learning_at) FILTER (WHERE d.day_index BETWEEN 2 AND 6) AS last_day_2_6_learning_at
  FROM selected_users u
  LEFT JOIN day_zero dz ON dz.user_id = u.id
  LEFT JOIN daily d ON d.user_id = u.id
  GROUP BY u.id, u.timezone, dz.local_date
)
SELECT
  'ACTIVITY'::text AS "recordType",
  user_id::text AS "userId",
  timezone,
  local_date::text AS "localDate",
  day_zero::text AS "dayZero",
  day_index AS "dayIndex",
  plan_id::text AS "planId",
  task_id::text AS "taskId",
  event_types::text[] AS "eventTypes",
  event_count AS "eventCount",
  first_learning_at AS "firstLearningAt",
  last_learning_at AS "lastLearningAt",
  NULL::bigint AS "day2To6ActiveDays",
  CASE WHEN day_index BETWEEN 2 AND 6 THEN 'DAY_2_6_CANDIDATE'
    ELSE 'OUTSIDE_DAY_2_6_WINDOW' END AS "returnReviewClass"
FROM daily
UNION ALL
SELECT
  'USER_SUMMARY', user_id::text, timezone, NULL, day_zero::text, NULL, NULL, NULL, NULL, NULL,
  first_day_2_6_learning_at, last_day_2_6_learning_at, day_2_6_active_days,
  CASE WHEN day_2_6_active_days > 0 THEN 'REVIEW_WITH_EXTERNAL_RECALL_SCHEDULE'
    ELSE 'NO_DAY_2_6_ACTIVITY' END
FROM user_summary
ORDER BY "recordType" DESC, "userId", "localDate" NULLS FIRST, "planId" NULLS FIRST, "taskId" NULLS FIRST
