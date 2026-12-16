ALTER TABLE "course_questions"
ADD COLUMN "pricing_snapshot" JSONB;

ALTER TABLE "course_exercise_submissions"
ADD COLUMN "pricing_snapshot" JSONB;
