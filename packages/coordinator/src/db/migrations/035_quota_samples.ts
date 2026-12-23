/**
 * 035_quota_samples: readings of subscription limits that a status plugin reports with its tracker
 * (`quota.windows.v1`), and the hosts the owner said share one account. The Time page forecasts
 * from them. Times are integer milliseconds since the epoch, because the forecast does arithmetic
 * on them. An empty `account_key` means the provider did not name the account.
 */
export const sql = `
CREATE TABLE quota_samples (
  host_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  source TEXT NOT NULL,
  account_key TEXT NOT NULL DEFAULT '',
  window_key TEXT NOT NULL,
  label TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  reset_at INTEGER,
  used_pct REAL NOT NULL,
  PRIMARY KEY (host_id, provider, source, account_key, window_key, observed_at)
);
CREATE INDEX quota_samples_observed ON quota_samples(observed_at);
CREATE TABLE quota_links (
  provider TEXT NOT NULL,
  source TEXT NOT NULL,
  host_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  PRIMARY KEY (provider, source, host_id)
);
`;
