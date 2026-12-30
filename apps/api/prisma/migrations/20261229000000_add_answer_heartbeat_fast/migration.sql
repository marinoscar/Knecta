-- #1405: true when the process writing an answer gives a sign of life every few
-- seconds, so that a short limit applies to it. Null for a version that does not,
-- which may run beside this one during an update: its answers keep the longer limit.
ALTER TABLE "data_chat_messages" ADD COLUMN "heartbeat_fast" BOOLEAN;
