-- SeedData: Insert the diagnostics permission (idempotent)
INSERT INTO "permissions" ("id", "name", "description")
VALUES
    (gen_random_uuid(), 'data_agent:diagnostics', 'Read and export Data Agent diagnostics of all users')
ON CONFLICT ("name") DO NOTHING;

-- SeedData: Assign the diagnostics permission to admin only
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" = 'admin'
  AND p."name" = 'data_agent:diagnostics'
ON CONFLICT DO NOTHING;
