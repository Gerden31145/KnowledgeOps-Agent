ALTER TABLE "course_generation_runs" ADD COLUMN "context_snapshot" JSONB;
ALTER TABLE "course_versions" ADD COLUMN "teaching_summary" JSONB;
