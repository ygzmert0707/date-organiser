CREATE TABLE `calendar_subscriptions` (
  `site_user_id` TEXT PRIMARY KEY NOT NULL REFERENCES `space_members`(`site_user_id`) ON DELETE CASCADE,
  `supabase_user_id` TEXT NOT NULL,
  `workspace_id` TEXT NOT NULL,
  `nonce` TEXT NOT NULL UNIQUE
);
