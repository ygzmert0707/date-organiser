CREATE TABLE `installations` (
  `origin` TEXT PRIMARY KEY NOT NULL,
  `subject` TEXT NOT NULL UNIQUE,
  `configuration` TEXT NOT NULL,
  `active` INTEGER NOT NULL DEFAULT 0 CHECK (`active` IN (0, 1)),
  `identity_provider_id` TEXT,
  `service_account_id` TEXT
);
--> statement-breakpoint
CREATE TABLE `space_members` (
  `email` TEXT PRIMARY KEY NOT NULL,
  `site_user_id` TEXT NOT NULL UNIQUE,
  `origin` TEXT NOT NULL REFERENCES `installations`(`origin`) ON DELETE CASCADE,
  `role` TEXT NOT NULL CHECK (`role` IN ('owner', 'partner')),
  `active` INTEGER NOT NULL DEFAULT 0 CHECK (`active` IN (0, 1)),
  UNIQUE (`origin`, `role`)
);
