-- #970: `tools` is now the default of `dataAgent.research.investigation.mode`
-- (it gave the best field-test results). A save of any Data Agent setting stores
-- the whole block, so existing deployments usually hold "pipeline" although
-- nobody chose it, and the new code default would never reach them.
-- Only a stored "pipeline" is changed; a missing path is left to the code
-- default. This runs once: an administrator can switch the loop off again in
-- Administration > Deep research after the update.

-- DataMigration: switch the stored investigation mode to the new default
UPDATE "system_settings"
SET "value" = jsonb_set("value", '{dataAgent,research,investigation,mode}', '"tools"'::jsonb, false)
WHERE "key" = 'global'
  AND "value" #>> '{dataAgent,research,investigation,mode}' = 'pipeline';
