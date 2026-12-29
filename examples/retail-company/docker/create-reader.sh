#!/bin/sh
# Runs once, when the database is created. The keeper gives this login its rights.
set -eu
psql -X -v ON_ERROR_STOP=1 -v password="$CASA_READER_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
CREATE ROLE casa_reader LOGIN PASSWORD :'password';
ALTER ROLE casa_reader SET default_transaction_read_only = on;
SQL
