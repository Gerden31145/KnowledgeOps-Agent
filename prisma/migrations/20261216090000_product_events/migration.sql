CREATE TABLE "product_events" (
    "id" UUID NOT NULL,
    "event_name" VARCHAR(40) NOT NULL,
    "anonymous_id" VARCHAR(43),
    "user_id" UUID,
    "plan_id" UUID,
    "task_id" UUID,
    "app_version" VARCHAR(64) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deduplication_key" VARCHAR(200),
    "attributes" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "product_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "analytics_identity_links" (
    "anonymous_id" VARCHAR(43) NOT NULL,
    "user_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "analytics_identity_links_pkey" PRIMARY KEY ("anonymous_id")
);

CREATE UNIQUE INDEX "product_events_deduplication_key_key" ON "product_events"("deduplication_key");
CREATE INDEX "product_events_anonymous_id_occurred_at_idx" ON "product_events"("anonymous_id", "occurred_at");
CREATE INDEX "product_events_user_id_plan_id_occurred_at_idx" ON "product_events"("user_id", "plan_id", "occurred_at");
CREATE INDEX "product_events_event_name_occurred_at_idx" ON "product_events"("event_name", "occurred_at");
CREATE INDEX "analytics_identity_links_user_id_idx" ON "analytics_identity_links"("user_id");

ALTER TABLE "product_events"
ADD CONSTRAINT "product_events_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "analytics_identity_links"
ADD CONSTRAINT "analytics_identity_links_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
