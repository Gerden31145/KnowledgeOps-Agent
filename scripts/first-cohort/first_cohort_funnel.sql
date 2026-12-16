WITH selected_users AS (
  SELECT u.id, u.timezone
  FROM users u
  WHERE u.id = ANY ($1::uuid[])
), first_plans AS (
  SELECT DISTINCT ON (g.user_id)
    g.user_id,
    g.id AS goal_id,
    p.id AS plan_id,
    p.created_at
  FROM learning_goals g
  JOIN plans p ON p.goal_id = g.id
  JOIN selected_users su ON su.id = g.user_id
  ORDER BY g.user_id, p.created_at, p.id
), first_goals AS (
  SELECT DISTINCT ON (user_id) user_id, id AS goal_id, created_at
  FROM learning_goals
  WHERE user_id IN (SELECT id FROM selected_users)
  ORDER BY user_id, created_at, id
), cohort_plans AS (
  SELECT
    su.id AS user_id,
    su.timezone,
    COALESCE(fp.goal_id, fg.goal_id) AS goal_id,
    fp.plan_id,
    COALESCE(fp.created_at, fg.created_at) AS cohort_created_at
  FROM selected_users su
  LEFT JOIN first_plans fp ON fp.user_id = su.id
  LEFT JOIN first_goals fg ON fg.user_id = su.id
), first_tasks AS (
  SELECT DISTINCT ON (cp.user_id)
    cp.user_id,
    t.id AS task_id
  FROM cohort_plans cp
  JOIN stages s ON s.plan_id = cp.plan_id
  JOIN tasks t ON t.stage_id = s.id AND t.type = 'COURSE'
  ORDER BY cp.user_id, s.position, t.position, t.id
), cohort AS (
  SELECT cp.*, ft.task_id
  FROM cohort_plans cp
  LEFT JOIN first_tasks ft ON ft.user_id = cp.user_id
), relevant_events AS (
  SELECT pe.user_id AS event_user_id, pe.anonymous_id, pe.event_name, pe.plan_id, pe.task_id,
    pe.attributes, pe.app_version, pe.occurred_at, c.user_id, c.goal_id, c.plan_id AS cohort_plan_id,
    c.task_id AS cohort_task_id, c.cohort_created_at
  FROM cohort c
  JOIN analytics_identity_links link ON link.user_id = c.user_id
  JOIN product_events pe ON pe.anonymous_id = link.anonymous_id
  WHERE pe.event_name IN ('goal_form_viewed', 'goal_submitted', 'login_started')
    AND (c.cohort_created_at IS NULL OR pe.occurred_at <= c.cohort_created_at)
  UNION ALL
  SELECT pe.user_id, pe.anonymous_id, pe.event_name, pe.plan_id, pe.task_id,
    pe.attributes, pe.app_version, pe.occurred_at, c.user_id, c.goal_id, c.plan_id,
    c.task_id, c.cohort_created_at
  FROM cohort c
  JOIN product_events pe ON pe.user_id = c.user_id
  WHERE pe.event_name IN (
    'goal_form_viewed', 'goal_submitted', 'login_started', 'login_succeeded',
    'learning_goal_created', 'plan_ready', 'plan_confirmed', 'course_ready',
    'course_started', 'course_content_viewed', 'exercise_submitted', 'course_passed'
  )
), scoped_events AS (
  SELECT
    user_id,
    CASE event_name
      WHEN 'goal_form_viewed' THEN 'goal_form_viewed'
      WHEN 'goal_submitted' THEN 'goal_submitted'
      WHEN 'login_started' THEN 'login_started'
      WHEN 'login_succeeded' THEN 'login_succeeded'
      WHEN 'learning_goal_created' THEN 'learning_goal_created'
      WHEN 'plan_ready' THEN 'plan_ready'
      WHEN 'plan_confirmed' THEN 'plan_confirmed'
      WHEN 'course_ready' THEN 'course_ready'
      WHEN 'course_started' THEN 'course_started'
      WHEN 'course_content_viewed' THEN 'course_content_viewed'
      WHEN 'exercise_submitted' THEN 'exercise_submitted'
      WHEN 'course_passed' THEN 'course_passed'
    END AS event_name,
    app_version,
    occurred_at
  FROM relevant_events
  WHERE
    (event_name IN ('goal_form_viewed', 'goal_submitted', 'login_started', 'login_succeeded')
      AND (cohort_created_at IS NULL OR occurred_at <= cohort_created_at))
    OR (event_name = 'learning_goal_created' AND attributes->>'goalId' = goal_id::text)
    OR (event_name IN ('plan_ready', 'plan_confirmed') AND plan_id = cohort_plan_id)
    OR (event_name IN (
      'course_ready', 'course_started', 'course_content_viewed', 'exercise_submitted', 'course_passed'
    ) AND plan_id = cohort_plan_id AND task_id = cohort_task_id)
), first_events AS (
  SELECT user_id, event_name, MIN(occurred_at) AS occurred_at
  FROM scoped_events
  GROUP BY user_id, event_name
), latest_events AS (
  SELECT DISTINCT ON (user_id) user_id, app_version, occurred_at
  FROM scoped_events
  ORDER BY user_id, occurred_at DESC, app_version DESC
), pivoted AS (
  SELECT
    c.user_id,
    c.goal_id,
    c.plan_id,
    c.task_id,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'goal_form_viewed') AS goal_form_viewed_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'goal_submitted') AS goal_submitted_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'login_started') AS login_started_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'login_succeeded') AS login_succeeded_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'learning_goal_created') AS learning_goal_created_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'plan_ready') AS plan_ready_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'plan_confirmed') AS plan_confirmed_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'course_ready') AS course_ready_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'course_started') AS course_started_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'course_content_viewed') AS course_content_viewed_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'exercise_submitted') AS exercise_submitted_at,
    MAX(fe.occurred_at) FILTER (WHERE fe.event_name = 'course_passed') AS course_passed_at
  FROM cohort c
  LEFT JOIN first_events fe ON fe.user_id = c.user_id
  GROUP BY c.user_id, c.goal_id, c.plan_id, c.task_id
), step_rows AS (
  SELECT p.*, steps.step_position, steps.step_name, steps.occurred_at
  FROM pivoted p
  CROSS JOIN LATERAL (VALUES
    (1, 'goal_form_viewed', p.goal_form_viewed_at),
    (2, 'goal_submitted', p.goal_submitted_at),
    (3, 'login_started', p.login_started_at),
    (4, 'login_succeeded', p.login_succeeded_at),
    (5, 'learning_goal_created', p.learning_goal_created_at),
    (6, 'plan_ready', p.plan_ready_at),
    (7, 'plan_confirmed', p.plan_confirmed_at),
    (8, 'course_ready', p.course_ready_at),
    (9, 'course_started', p.course_started_at),
    (10, 'course_content_viewed', p.course_content_viewed_at),
    (11, 'exercise_submitted', p.exercise_submitted_at),
    (12, 'course_passed', p.course_passed_at)
  ) AS steps(step_position, step_name, occurred_at)
), ordered_steps AS (
  SELECT sr.*
  FROM step_rows sr
  WHERE sr.occurred_at IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM step_rows earlier
      WHERE earlier.user_id = sr.user_id
        AND earlier.step_position < sr.step_position
        AND earlier.occurred_at IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM step_rows earlier
      WHERE earlier.user_id = sr.user_id
        AND earlier.step_position < sr.step_position
        AND earlier.occurred_at > sr.occurred_at
    )
), related_failures AS (
  SELECT c.user_id, MAX(r.finished_at) AS failed_at, MAX(r.app_version) AS app_version
  FROM cohort c
  JOIN plan_generation_runs r ON r.goal_id = c.goal_id
  WHERE r.status IN ('FAILED', 'TIMED_OUT')
  GROUP BY c.user_id
  UNION ALL
  SELECT c.user_id, MAX(r.finished_at), MAX(r.app_version)
  FROM cohort c
  JOIN courses course ON course.task_id = c.task_id
  JOIN course_generation_runs r ON r.course_id = course.id
  WHERE r.status IN ('FAILED', 'TIMED_OUT')
  GROUP BY c.user_id
), failures AS (
  SELECT user_id, MAX(failed_at) AS failed_at,
    NULLIF(MAX(app_version) FILTER (WHERE app_version IS NOT NULL), '') AS app_version
  FROM related_failures
  GROUP BY user_id
), user_summary AS (
  SELECT
    p.*,
    COALESCE(farthest.step_position, 0) AS farthest_position,
    GREATEST(
      p.goal_form_viewed_at, p.goal_submitted_at, p.login_started_at, p.login_succeeded_at,
      p.learning_goal_created_at, p.plan_ready_at, p.plan_confirmed_at, p.course_ready_at,
      p.course_started_at, p.course_content_viewed_at, p.exercise_submitted_at, p.course_passed_at
    ) AS last_event_at
  FROM pivoted p
  LEFT JOIN LATERAL (
    SELECT MAX(os.step_position) AS step_position
    FROM ordered_steps os
    WHERE os.user_id = p.user_id
  ) farthest ON TRUE
), named_summary AS (
  SELECT us.*, steps.step_name AS farthest_step
  FROM user_summary us
  LEFT JOIN (VALUES
    (0, 'none'), (1, 'goal_form_viewed'), (2, 'goal_submitted'), (3, 'login_started'),
    (4, 'login_succeeded'), (5, 'learning_goal_created'), (6, 'plan_ready'),
    (7, 'plan_confirmed'), (8, 'course_ready'), (9, 'course_started'),
    (10, 'course_content_viewed'), (11, 'exercise_submitted'), (12, 'course_passed')
  ) AS steps(step_position, step_name) ON steps.step_position = us.farthest_position
)
SELECT
  'USER'::text AS "recordType",
  ns.user_id::text AS "userId",
  ns.goal_id::text AS "goalId",
  ns.plan_id::text AS "planId",
  ns.task_id::text AS "firstTaskId",
  NULL::integer AS "stepPosition",
  NULL::text AS "stepName",
  NULL::bigint AS "cohortSize",
  NULL::bigint AS "previousStepCount",
  NULL::bigint AS "stepCount",
  NULL::numeric AS "conversionRate",
  ns.farthest_step AS "farthestStep",
  ns.last_event_at AS "lastEventAt",
  CASE
    WHEN ns.farthest_position = 12 THEN 'COMPLETED'
    WHEN f.failed_at IS NOT NULL AND f.failed_at >= COALESCE(ns.last_event_at, '-infinity'::timestamptz)
      THEN 'TECHNICAL_FAILURE'
    WHEN EXISTS (
      SELECT 1 FROM step_rows later
      WHERE later.user_id = ns.user_id
        AND later.step_position > ns.farthest_position
        AND later.occurred_at IS NOT NULL
    ) THEN 'DATA_INCOMPLETE'
    ELSE 'EXPERIENCE_OR_MOTIVATION_REVIEW'
  END AS "dropoutClass",
  COALESCE(le.app_version, f.app_version, 'UNKNOWN') AS "release",
  ns.goal_form_viewed_at AS "goalFormViewedAt",
  ns.goal_submitted_at AS "goalSubmittedAt",
  ns.login_started_at AS "loginStartedAt",
  ns.login_succeeded_at AS "loginSucceededAt",
  ns.learning_goal_created_at AS "learningGoalCreatedAt",
  ns.plan_ready_at AS "planReadyAt",
  ns.plan_confirmed_at AS "planConfirmedAt",
  ns.course_ready_at AS "courseReadyAt",
  ns.course_started_at AS "courseStartedAt",
  ns.course_content_viewed_at AS "courseContentViewedAt",
  ns.exercise_submitted_at AS "exerciseSubmittedAt",
  ns.course_passed_at AS "coursePassedAt"
FROM named_summary ns
LEFT JOIN failures f ON f.user_id = ns.user_id
LEFT JOIN latest_events le ON le.user_id = ns.user_id
UNION ALL
SELECT
  'STEP_SUMMARY', NULL, NULL, NULL, NULL,
  steps.step_position,
  steps.step_name,
  (SELECT COUNT(*) FROM pivoted),
  CASE WHEN steps.step_position = 1 THEN (SELECT COUNT(*) FROM pivoted)
    ELSE COUNT(os.user_id) FILTER (WHERE os.step_position = steps.step_position - 1) END,
  COUNT(os.user_id) FILTER (WHERE os.step_position = steps.step_position),
  ROUND(
    COUNT(os.user_id) FILTER (WHERE os.step_position = steps.step_position)::numeric
    / NULLIF(CASE WHEN steps.step_position = 1 THEN (SELECT COUNT(*) FROM pivoted)
      ELSE COUNT(os.user_id) FILTER (WHERE os.step_position = steps.step_position - 1) END, 0),
    4
  ),
  NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM (VALUES
  (1, 'goal_form_viewed'), (2, 'goal_submitted'), (3, 'login_started'),
  (4, 'login_succeeded'), (5, 'learning_goal_created'), (6, 'plan_ready'),
  (7, 'plan_confirmed'), (8, 'course_ready'), (9, 'course_started'),
  (10, 'course_content_viewed'), (11, 'exercise_submitted'), (12, 'course_passed')
) AS steps(step_position, step_name)
LEFT JOIN ordered_steps os ON TRUE
GROUP BY steps.step_position, steps.step_name
ORDER BY "recordType" DESC, "userId", "stepPosition"
