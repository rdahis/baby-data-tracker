-- A feed is now one or more breastfeeds and bottles given close together.
-- Each row of `feeds` stays one part, and parts with the same feed_id are one feed. A feed gets no table of its own,
-- because it has nothing of its own beyond its parts.
-- The phone picks feed_id for new parts (public/feeds.js). Here, existing rows are grouped by the same rule:
-- a part joins the feed before it if it starts at most 60 minutes after that feed's last part ended.
ALTER TABLE feeds ADD COLUMN feed_id TEXT;
CREATE INDEX feeds_feed ON feeds (feed_id);

-- end_before: when the latest-ending earlier part ended. A running timer counts as ending now.
-- opens: 1 when the part starts a new feed. n: which feed it is in, counting from the first.
-- Each feed takes the id of its first part.
WITH ordered AS (
  SELECT id, started_at,
    MAX(julianday(ifnull(ended_at, 'now'))) OVER (ORDER BY started_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS end_before
  FROM feeds WHERE deleted_at IS NULL
), marked AS (
  SELECT id, started_at, end_before IS NULL OR round((julianday(started_at) - end_before) * 86400) > 3600 AS opens
  FROM ordered
), numbered AS (
  SELECT id, opens, SUM(opens) OVER (ORDER BY started_at, id) AS n FROM marked
)
UPDATE feeds SET feed_id = (
  SELECT first.id FROM numbered AS me JOIN numbered AS first ON first.n = me.n AND first.opens = 1 WHERE me.id = feeds.id
);

-- Deleted rows each become a feed of their own, so Undo still brings them back.
UPDATE feeds SET feed_id = id WHERE feed_id IS NULL;
