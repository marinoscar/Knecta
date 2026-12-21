-- SeedData: Insert benchmark permissions (idempotent)
INSERT INTO "permissions" ("id", "name", "description")
VALUES
    (gen_random_uuid(), 'benchmarks:read', 'View benchmarks, suites and scorecards'),
    (gen_random_uuid(), 'benchmarks:run', 'Start and manage benchmarks and suites (spends LLM budget)')
ON CONFLICT ("name") DO NOTHING;

-- SeedData: Assign benchmark permissions to admin only
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" = 'admin'
  AND p."name" IN ('benchmarks:read', 'benchmarks:run')
ON CONFLICT DO NOTHING;
