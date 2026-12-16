WITH deleted_events AS (
  DELETE FROM product_events
  WHERE occurred_at < $1::timestamptz
  RETURNING id
), deleted_identity_links AS (
  DELETE FROM analytics_identity_links link
  WHERE $2::timestamptz IS NOT NULL
    AND link.linked_at < $2::timestamptz
    AND NOT EXISTS (
      SELECT 1 FROM product_events pe
      WHERE pe.anonymous_id = link.anonymous_id
        AND pe.occurred_at >= $1::timestamptz
    )
  RETURNING link.anonymous_id
)
SELECT
  (SELECT COUNT(*) FROM deleted_events) AS "deletedEventCount",
  (SELECT COUNT(*) FROM deleted_identity_links) AS "deletedIdentityLinkCount"
