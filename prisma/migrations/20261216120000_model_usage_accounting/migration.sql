ALTER TABLE "plan_generation_runs"
ADD COLUMN "app_version" VARCHAR(64),
ADD COLUMN "model_accounting" JSONB,
ADD COLUMN "pricing_snapshot" JSONB;

ALTER TABLE "course_generation_runs"
ADD COLUMN "app_version" VARCHAR(64),
ADD COLUMN "model_accounting" JSONB,
ADD COLUMN "pricing_snapshot" JSONB;

ALTER TABLE "course_questions"
ADD COLUMN "app_version" VARCHAR(64),
ADD COLUMN "model_accounting" JSONB;

ALTER TABLE "course_exercise_submissions"
ADD COLUMN "app_version" VARCHAR(64),
ADD COLUMN "model_accounting" JSONB;
