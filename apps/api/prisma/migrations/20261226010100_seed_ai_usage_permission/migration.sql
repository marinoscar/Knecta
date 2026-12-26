-- SeedData: Insert the AI usage permission (idempotent)
INSERT INTO "permissions" ("id", "name", "description")
VALUES
    (gen_random_uuid(), 'ai_usage:read', 'View and export the AI usage of all users')
ON CONFLICT ("name") DO NOTHING;

-- SeedData: Assign the AI usage permission to admin only
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" = 'admin'
  AND p."name" = 'ai_usage:read'
ON CONFLICT DO NOTHING;
