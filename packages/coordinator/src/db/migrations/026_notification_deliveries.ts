/**
 * 026_notification_deliveries: one notification per session per push subscription, tracked by
 * what each subscription last received (replaces the per-session `notifications` row). Push
 * subscriptions and presence remember the form factor the client reported. The old notification
 * settings (quiet hours, private previews, preferred device) are gone; the key is reused for the
 * away time.
 */
export const sql = `
DROP TABLE notifications;
CREATE TABLE notification_deliveries (
  endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  notice_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (endpoint, tag)
);
ALTER TABLE push_subscriptions ADD COLUMN form_factor TEXT;
ALTER TABLE presence ADD COLUMN form_factor TEXT;
DELETE FROM settings WHERE key = 'notificationSettings';
UPDATE devices SET json = json_remove(json, '$.preferredMobile');
`;
