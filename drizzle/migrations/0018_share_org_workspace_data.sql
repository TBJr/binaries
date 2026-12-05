-- Share recipients, lists, suppressions, consent, campaigns, and delivery jobs
-- across all organization users via the synthetic org_workspace owner.

-- Align system role permissions with ROLE_TEMPLATES (Vercel does not re-seed on request).
INSERT INTO "app_permissions" ("id", "key", "description", "category")
VALUES
  ('contacts.update', 'contacts.update', 'Edit contacts you are allowed to access', 'Contacts'),
  ('contacts.export', 'contacts.export', 'Export contacts', 'Contacts'),
  ('lists.create', 'lists.create', 'Create contact lists', 'Lists'),
  ('lists.update', 'lists.update', 'Edit contact lists you are allowed to access', 'Lists')
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "app_role_permissions" ("role_id", "permission_id")
VALUES
  ('role_campaign-manager', 'contacts.update'),
  ('role_campaign-manager', 'lists.create'),
  ('role_campaign-manager', 'lists.update'),
  ('role_user', 'contacts.update'),
  ('role_user', 'lists.create'),
  ('role_user', 'lists.update'),
  ('role_admin', 'contacts.update'),
  ('role_admin', 'lists.create'),
  ('role_admin', 'lists.update'),
  ('role_admin', 'contacts.export')
ON CONFLICT DO NOTHING;

INSERT INTO "user" (
  id,
  name,
  email,
  email_verified,
  role,
  banned,
  ban_reason,
  must_change_password,
  two_factor_enabled,
  created_at,
  updated_at
) VALUES (
  'org_workspace',
  'Organization workspace',
  'workspace@system.local',
  true,
  'user',
  true,
  'system_workspace',
  false,
  false,
  now(),
  now()
)
ON CONFLICT (id) DO NOTHING;

-- Remap list memberships that point at duplicate emails onto the workspace contact,
-- then drop conflicting contact rows owned by any non-workspace user.
UPDATE contact_list_members clm
SET contact_id = workspace.id
FROM contacts source
INNER JOIN contacts workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.email = source.email
WHERE clm.contact_id = source.id
  AND source.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1
    FROM contact_list_members existing
    WHERE existing.list_id = clm.list_id
      AND existing.contact_id = workspace.id
  );

DELETE FROM contact_list_members clm
USING contacts source
INNER JOIN contacts workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.email = source.email
WHERE clm.contact_id = source.id
  AND source.user_id <> 'org_workspace';

-- Keep campaign recipient snapshots pointing at the surviving workspace contact.
UPDATE campaign_recipients cr
SET contact_id = workspace.id
FROM contacts source
INNER JOIN contacts workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.email = source.email
WHERE cr.contact_id = source.id
  AND source.user_id <> 'org_workspace';

UPDATE campaign_recipient_sources crs
SET contact_id = workspace.id
FROM contacts source
INNER JOIN contacts workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.email = source.email
WHERE crs.contact_id = source.id
  AND source.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1
    FROM campaign_recipient_sources existing
    WHERE existing.campaign_id = crs.campaign_id
      AND existing.source_type = 'contact'
      AND existing.contact_id = workspace.id
  );

DELETE FROM campaign_recipient_sources crs
USING contacts source
INNER JOIN contacts workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.email = source.email
WHERE crs.contact_id = source.id
  AND source.user_id <> 'org_workspace';

DELETE FROM contacts source
WHERE source.user_id <> 'org_workspace'
  AND EXISTS (
    SELECT 1 FROM contacts workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.email = source.email
  );

-- Move remaining non-conflicting contacts.
UPDATE contacts c
SET user_id = 'org_workspace',
    updated_at = now()
WHERE c.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1 FROM contacts workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.email = c.email
  );

-- Remap members of conflicting-named lists onto the workspace list, then delete sources.
UPDATE contact_list_members clm
SET list_id = workspace.id
FROM contact_lists source
INNER JOIN contact_lists workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.name = source.name
WHERE clm.list_id = source.id
  AND source.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1
    FROM contact_list_members existing
    WHERE existing.list_id = workspace.id
      AND existing.contact_id = clm.contact_id
  );

DELETE FROM contact_list_members clm
USING contact_lists source
INNER JOIN contact_lists workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.name = source.name
WHERE clm.list_id = source.id
  AND source.user_id <> 'org_workspace';

UPDATE campaign_recipient_sources crs
SET contact_list_id = workspace.id
FROM contact_lists source
INNER JOIN contact_lists workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.name = source.name
WHERE crs.contact_list_id = source.id
  AND source.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1
    FROM campaign_recipient_sources existing
    WHERE existing.campaign_id = crs.campaign_id
      AND existing.source_type = 'list'
      AND existing.contact_list_id = workspace.id
  );

DELETE FROM campaign_recipient_sources crs
USING contact_lists source
INNER JOIN contact_lists workspace
  ON workspace.user_id = 'org_workspace'
 AND workspace.name = source.name
WHERE crs.contact_list_id = source.id
  AND source.user_id <> 'org_workspace';

DELETE FROM contact_lists source
WHERE source.user_id <> 'org_workspace'
  AND EXISTS (
    SELECT 1 FROM contact_lists workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.name = source.name
  );

-- Move remaining non-conflicting lists.
UPDATE contact_lists cl
SET user_id = 'org_workspace',
    updated_at = now()
WHERE cl.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1 FROM contact_lists workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.name = cl.name
  );

-- Suppressions: drop conflicting source rows, move the rest.
DELETE FROM email_suppressions source
WHERE source.user_id <> 'org_workspace'
  AND EXISTS (
    SELECT 1 FROM email_suppressions workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.email = source.email
  );

UPDATE email_suppressions s
SET user_id = 'org_workspace',
    updated_at = now()
WHERE s.user_id <> 'org_workspace'
  AND NOT EXISTS (
    SELECT 1 FROM email_suppressions workspace
    WHERE workspace.user_id = 'org_workspace'
      AND workspace.email = s.email
  );

-- Consent events follow contacts ownership.
UPDATE contact_consent_events e
SET user_id = 'org_workspace'
WHERE e.user_id <> 'org_workspace';

-- Campaigns and campaign delivery jobs become shared workspace data.
UPDATE campaigns
SET user_id = 'org_workspace',
    updated_at = now()
WHERE user_id <> 'org_workspace';

UPDATE delivery_jobs
SET user_id = 'org_workspace',
    updated_at = now()
WHERE user_id <> 'org_workspace';
