BEGIN;

CREATE TABLE "scenarios" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "description" VARCHAR(240) NOT NULL,
    CONSTRAINT "scenarios_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scenarios_plan_id_fkey" FOREIGN KEY ("plan_id")
        REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "scenarios_plan_id_key_key" ON "scenarios"("plan_id", "key");

ALTER TABLE "courses" ADD COLUMN "scenario_id" UUID;
CREATE INDEX "courses_scenario_id_idx" ON "courses"("scenario_id");
ALTER TABLE "courses" ADD CONSTRAINT "courses_scenario_id_fkey"
    FOREIGN KEY ("scenario_id") REFERENCES "scenarios"("id")
    ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- Deduplicate within one plan only. Conflicting descriptions for the same key
-- fail the unique index and roll back instead of silently losing an outline.
INSERT INTO "scenarios" ("id", "plan_id", "key", "description")
SELECT gen_random_uuid(), plan_id, scenario->>'id', scenario->>'description'
FROM (
    SELECT DISTINCT s.plan_id, c.teaching_plan->'scenario' AS scenario
    FROM courses c
    JOIN tasks t ON t.id = c.task_id
    JOIN stages s ON s.id = t.stage_id
    WHERE jsonb_typeof(c.teaching_plan->'scenario') = 'object'
) AS definitions;

UPDATE courses c
SET scenario_id = sc.id, teaching_plan = c.teaching_plan - 'scenario'
FROM tasks t
JOIN stages s ON s.id = t.stage_id
JOIN scenarios sc ON sc.plan_id = s.plan_id
WHERE c.task_id = t.id AND sc.key = c.teaching_plan #>> '{scenario,id}';

UPDATE courses SET teaching_plan = teaching_plan - 'scenario'
WHERE teaching_plan->'scenario' = 'null'::jsonb;

COMMIT;
