-- SeedData: The permission to make a public link to an own chat, for Admin and Contributor.
-- On an empty database the roles are not there yet: the seed adds them and their permissions.
INSERT INTO "permissions" ("id", "name", "description")
VALUES (gen_random_uuid(), 'data_agent:share', 'Make public links to own data agent chats')
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" IN ('admin', 'contributor')
  AND p."name" = 'data_agent:share'
ON CONFLICT DO NOTHING;

-- Public chat links are off by default. A deployment that already has users keeps them on, so that
-- its links go on working. A new installation has no users yet when this runs, before the seed.
-- Nothing else of the row changes; a stored switch is kept.
UPDATE "system_settings"
SET "value" = "value" || jsonb_build_object(
  'access',
  (CASE WHEN jsonb_typeof("value" -> 'access') = 'object' THEN "value" -> 'access' ELSE '{}'::jsonb END)
    || '{"publicChatLinks": {"enabled": true}}'::jsonb
)
WHERE "key" = 'global'
  AND jsonb_typeof("value") = 'object'
  AND "value" #> '{access,publicChatLinks,enabled}' IS NULL
  AND EXISTS (SELECT 1 FROM "users");

-- Users but no settings row (the seed never ran): the row the API would create, with the switch on.
INSERT INTO "system_settings" ("id", "key", "value", "updated_at")
SELECT gen_random_uuid(),
       'global',
       '{"ui": {"allowUserThemeOverride": true}, "features": {}, "access": {"publicChatLinks": {"enabled": true}}}'::jsonb,
       now()
WHERE EXISTS (SELECT 1 FROM "users")
ON CONFLICT ("key") DO NOTHING;
