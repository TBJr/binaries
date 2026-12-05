-- Rewrite stored sender addresses from the old support@ identity to sales@.
UPDATE email_drafts
SET sender_email = 'sales@mail.binaries.nl'
WHERE lower(sender_email) = 'support@mail.binaries.nl';
--> statement-breakpoint
UPDATE campaigns
SET sender_email = 'sales@mail.binaries.nl'
WHERE lower(sender_email) = 'support@mail.binaries.nl';
