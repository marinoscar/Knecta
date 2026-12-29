-- SeedData: Let the Viewer role ask questions (create, send and delete own chats).
-- An existing deployment is not seeded again. On an empty database the role and
-- the permissions are not there yet and nothing is inserted: the seed adds them.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" = 'viewer'
  AND p."name" IN ('data_agent:write', 'data_agent:delete')
ON CONFLICT DO NOTHING;

-- The seeded description said "Read-only access". A text an administrator changed is kept.
UPDATE "roles"
SET "description" = 'Can view content, ask questions and manage own settings'
WHERE "name" = 'viewer'
  AND "description" = 'Read-only access - can view content and manage own settings';
