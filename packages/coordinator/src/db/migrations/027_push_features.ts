/**
 * 027_push_features: what each push subscription's web app handles (`features`), the web app's
 * origin (for declarative pushes) and the app icon badge it last received (`badge`).
 */
export const sql = `
ALTER TABLE push_subscriptions ADD COLUMN features TEXT;
ALTER TABLE push_subscriptions ADD COLUMN origin TEXT;
ALTER TABLE push_subscriptions ADD COLUMN badge INTEGER;
`;
