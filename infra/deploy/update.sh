#!/usr/bin/env bash
# =============================================================================
# update.sh - Update Knecta on VPS to the latest version
# =============================================================================
# Location on VPS: /opt/infra/apps/knecta/update.sh
#
# This script updates a running Knecta installation:
#   1. Pulls latest code from origin/main
#      and syncs compose.yml, rollback.sh and update.sh from repo/infra/deploy
#      into this directory (re-running itself once if update.sh changed).
#      If this directory is tracked by git (an infrastructure repo), nothing
#      is copied: it warns about files that differ and uses the local copies.
#   2. Rebuilds Docker images
#   3. Runs database migrations (Prisma)
#   4. Restarts all services (zero-downtime for dependencies)
#   5. Updates VPS proxy config if changed
#   6. Verifies service health
#
# After each update, writes .update-state with commit and migration info.
# Use rollback.sh to revert to the previous version (including migrations).
#
# "Up to date" is decided from the commit that was last deployed SUCCESSFULLY
# (.deployed-commit, written only after the health checks pass), not from the
# repository checkout. A failed build, migration or start therefore leaves
# .deployed-commit unchanged and the next run rebuilds. When .deployed-commit
# is missing, the commit recorded in the running api container is used
# (image label / KNECTA_GIT_SHA); when that is unknown too, it rebuilds.
#
# Usage:
#   cd /opt/infra/apps/knecta
#   ./update.sh              # Standard update
#   ./update.sh --no-cache   # Force full rebuild (slower, use if layers are stale)
#   ./update.sh --skip-proxy # Skip proxy config update
#   ./update.sh --force      # Rebuild even if the latest commit is already deployed
#
# Prerequisites:
#   - Knecta already installed via install-knecta.sh
#   - .env file configured
#   - Services currently running
#
# For first-time installation, use install-knecta.sh instead.
# =============================================================================
set -euo pipefail

ORIGINAL_ARGS=("$@")

KNECTA_DIR="/opt/infra/apps/knecta"
REPO_DIR="${KNECTA_DIR}/repo"
BRANCH="main"
STATE_FILE="${KNECTA_DIR}/.update-state"
DEPLOYED_FILE="${KNECTA_DIR}/.deployed-commit"
PROXY_CONF_DIR="/opt/infra/proxy/nginx/conf.d"
BUILD_FLAGS=""
SKIP_PROXY=false
FORCE=false

# Parse arguments
for arg in "$@"; do
    case $arg in
        --no-cache)
            BUILD_FLAGS="--no-cache"
            ;;
        --skip-proxy)
            SKIP_PROXY=true
            ;;
        --force)
            FORCE=true
            ;;
        --help|-h)
            echo "Usage: ./update.sh [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  --no-cache     Force full Docker rebuild (no layer cache)"
            echo "  --skip-proxy   Skip VPS proxy config update"
            echo "  --force        Rebuild and restart even if the latest commit is already deployed"
            echo "  --help, -h     Show this help message"
            exit 0
            ;;
        *)
            echo "Unknown option: $arg"
            echo "Run ./update.sh --help for usage"
            exit 1
            ;;
    esac
done

log() { echo "[knecta] $*"; }

# GET a path on the api container and print the body; non-zero on failure.
# The api image is node:24-slim, which has no wget/curl, so use Node's fetch.
api_get() {
    docker compose exec -T api node -e \
        "fetch('http://localhost:3000'+process.argv[1]).then(async r=>{process.stdout.write(await r.text());process.exit(r.ok?0:1)}).catch(()=>process.exit(1))" \
        "$1"
}

# Prints the full SHA if $1 is a 7-40 hex commit that exists in the repo.
resolve_commit() {
    local candidate="$1"
    if [[ "${candidate}" =~ ^[0-9a-fA-F]{7,40}$ ]]; then
        git -C "${REPO_DIR}" rev-parse --verify --quiet "${candidate}^{commit}" 2>/dev/null || true
    fi
}

# Commit recorded in the running api container (image label, then env), if any.
running_api_commit() {
    local cid sha=""
    cid=$(cd "${KNECTA_DIR}" && docker compose ps -q api 2>/dev/null | head -n1 || true)
    [ -n "${cid}" ] || return 0
    sha=$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "${cid}" 2>/dev/null || true)
    if [ -z "${sha}" ] || [ "${sha}" = "<no value>" ]; then
        sha=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "${cid}" 2>/dev/null \
            | sed -n 's/^KNECTA_GIT_SHA=//p' | head -n1 || true)
    fi
    resolve_commit "${sha}"
}

# Sets DEPLOYED_FULL / DEPLOYED_SOURCE to the commit that is actually deployed:
# .deployed-commit, else the running container's recorded commit, else empty
# (unknown -> rebuild).
find_deployed_commit() {
    DEPLOYED_FULL=""
    DEPLOYED_SOURCE=""
    if [ -f "${DEPLOYED_FILE}" ]; then
        DEPLOYED_FULL=$(resolve_commit "$(tr -d '[:space:]' < "${DEPLOYED_FILE}")")
        if [ -n "${DEPLOYED_FULL}" ]; then
            DEPLOYED_SOURCE=".deployed-commit"
            return 0
        fi
    fi
    DEPLOYED_FULL=$(running_api_commit || true)
    if [ -n "${DEPLOYED_FULL}" ]; then
        DEPLOYED_SOURCE="running api container"
    fi
}

# True when ${KNECTA_DIR} is itself tracked by git (e.g. /opt/infra is a
# checkout of an infrastructure repo). Its deploy files are then owned by that
# repo: never copy over them, or its checkout becomes dirty.
deploy_dir_is_git_managed() {
    local top repo_top
    top=$(git -C "${KNECTA_DIR}" rev-parse --show-toplevel 2>/dev/null) || return 1
    repo_top=$(git -C "${REPO_DIR}" rev-parse --show-toplevel 2>/dev/null || true)
    [ -n "${top}" ] && [ "${top}" != "${repo_top}" ]
}

# =============================================================================
# Pre-flight checks
# =============================================================================
log "============================================"
log " Knecta Updater"
log "============================================"
log ""

# Check we're in the right directory
if [ ! -f "${KNECTA_DIR}/compose.yml" ]; then
    log "ERROR: compose.yml not found at ${KNECTA_DIR}/compose.yml"
    log "Are you running from the correct directory?"
    log "Expected: ${KNECTA_DIR}"
    exit 1
fi

# Check repo exists
if [ ! -d "${REPO_DIR}/.git" ]; then
    log "ERROR: Repository not found at ${REPO_DIR}"
    log "Run install-knecta.sh first for initial setup."
    exit 1
fi

# Check .env exists
if [ ! -f "${KNECTA_DIR}/.env" ]; then
    log "ERROR: .env file not found."
    log "Run install-knecta.sh first for initial setup."
    exit 1
fi

# Load env vars needed by this script
set -a
# shellcheck disable=SC1091
source "${KNECTA_DIR}/.env"
set +a

# -----------------------------------------------
# Step 1: Pull latest code
# -----------------------------------------------
log ""
log "[1/6] Pulling latest code from origin/${BRANCH}..."
cd "${REPO_DIR}"
git fetch origin

LOCAL_HEAD=$(git rev-parse HEAD)
REMOTE_HEAD=$(git rev-parse "origin/${BRANCH}")
NEW_COMMIT=$(git rev-parse --short "${REMOTE_HEAD}")

# What is really running? (Not what the checkout says: a failed earlier run
# may have moved the checkout without deploying it.)
find_deployed_commit

if [ -n "${DEPLOYED_FULL}" ]; then
    FROM_FULL="${DEPLOYED_FULL}"
    log "  Deployed version: $(git rev-parse --short "${DEPLOYED_FULL}") (from ${DEPLOYED_SOURCE})"
else
    FROM_FULL="${LOCAL_HEAD}"
    log "  Deployed version: unknown (no .deployed-commit and the running api reports no commit)"
fi
CURRENT_COMMIT=$(git rev-parse --short "${FROM_FULL}")

if [ -n "${DEPLOYED_FULL}" ] && [ "${DEPLOYED_FULL}" = "${REMOTE_HEAD}" ]; then
    if [ "${FORCE}" = "true" ]; then
        log "  ${NEW_COMMIT} is already deployed; rebuilding anyway (--force)."
    else
        log "  Already up to date (${NEW_COMMIT} is deployed). Nothing to do."
        log ""
        log "  To rebuild anyway:  ./update.sh --force   (add --no-cache for a clean build)"
        exit 0
    fi
fi

if [ -z "${DEPLOYED_FULL}" ]; then
    log "  Deployed commit unknown: rebuilding ${NEW_COMMIT} to be safe."
elif [ "${LOCAL_HEAD}" = "${REMOTE_HEAD}" ]; then
    log "  Checkout is already at ${NEW_COMMIT} but ${CURRENT_COMMIT} is what was last"
    log "  deployed successfully (a previous update did not finish). Rebuilding."
fi

if git merge-base --is-ancestor "${FROM_FULL}" "${REMOTE_HEAD}" 2>/dev/null; then
    COMMIT_COUNT=$(git rev-list "${FROM_FULL}..${REMOTE_HEAD}" --count)
    log "  ${COMMIT_COUNT} new commit(s): ${CURRENT_COMMIT} -> ${NEW_COMMIT}"
    if [ "${COMMIT_COUNT}" -gt 0 ]; then
        log ""
        log "  Changes:"
        git log --oneline "${FROM_FULL}..${REMOTE_HEAD}" | while read -r line; do
            log "    ${line}"
        done
    fi
else
    COMMIT_COUNT="?"
    log "  Moving ${CURRENT_COMMIT} -> ${NEW_COMMIT} (not a fast-forward)."
fi

# Migrations present in the deployed commit (for rollback state)
MIGRATIONS_BEFORE=$(git ls-tree --name-only "${FROM_FULL}" -- apps/api/prisma/migrations/ 2>/dev/null \
    | sed 's|apps/api/prisma/migrations/||' \
    | grep -v migration_lock.toml | sort || true)

# Apply changes (the checkout moves now, but .deployed-commit only moves after
# the health checks pass, so a failure here is retried by the next run)
git reset --hard "${REMOTE_HEAD}"
cd "${KNECTA_DIR}"
log ""
log "  Code updated to ${NEW_COMMIT}."

# The deploy files in ${KNECTA_DIR} are copies of repo/infra/deploy (DEPLOY.md);
# git does not update them. .env is never touched here.
DEPLOY_DIR_GIT=false
if deploy_dir_is_git_managed; then
    DEPLOY_DIR_GIT=true
    # Owned by the infrastructure repo: only report drift, never copy.
    DRIFTED=""
    for f in compose.yml rollback.sh update.sh knecta.conf; do
        src="${REPO_DIR}/infra/deploy/${f}"
        [ -f "${src}" ] || continue
        if [ ! -f "${KNECTA_DIR}/${f}" ] || ! cmp -s "${src}" "${KNECTA_DIR}/${f}"; then
            DRIFTED="${DRIFTED} ${f}"
        fi
    done
    if [ -n "${DRIFTED}" ]; then
        log ""
        log "  WARNING: These deploy files differ from the Knecta repo:${DRIFTED}"
        log "  ${KNECTA_DIR} is managed by git: update them in the infrastructure repo"
        log "  (git pull in its checkout) — using the local copies."
        log ""
    fi
fi

# Not git-managed: sync compose.yml (build args) and the scripts from the repo,
# then re-run once if update.sh itself changed. knecta.conf: proxy step.
UPDATE_SCRIPT_CHANGED=false
if [ "${DEPLOY_DIR_GIT}" != "true" ]; then
    for f in compose.yml rollback.sh update.sh; do
        src="${REPO_DIR}/infra/deploy/${f}"
        dest="${KNECTA_DIR}/${f}"
        [ -f "${src}" ] || continue
        if [ -f "${dest}" ] && cmp -s "${src}" "${dest}"; then
            continue
        fi
        [ -f "${dest}" ] && cp -p "${dest}" "${dest}.bak"
        # Write a new file and rename it over the old one: the running bash keeps
        # reading the old update.sh inode instead of a half-overwritten file.
        cp "${src}" "${dest}.new"
        case "${f}" in *.sh) chmod +x "${dest}.new" ;; esac
        mv -f "${dest}.new" "${dest}"
        log "  Synced ${f} from repo/infra/deploy (previous copy: ${f}.bak)"
        [ "${f}" = "update.sh" ] && UPDATE_SCRIPT_CHANGED=true
    done
fi

if [ "${UPDATE_SCRIPT_CHANGED}" = "true" ]; then
    if [ "${KNECTA_UPDATE_REEXEC:-}" = "1" ]; then
        log "  update.sh changed again after a re-run; continuing with this copy."
    else
        log "  update.sh itself changed: re-running the new version..."
        log ""
        # .deployed-commit has not moved, so the new copy still rebuilds even
        # though the checkout is already at origin/${BRANCH}.
        export KNECTA_UPDATE_REEXEC=1
        exec "${KNECTA_DIR}/update.sh" "${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}"
    fi
fi

# Detect new migrations and save update state for rollback.sh
MIGRATIONS_AFTER=$(ls -1 "${REPO_DIR}/apps/api/prisma/migrations/" 2>/dev/null \
    | grep -v migration_lock.toml | sort || true)
MIGRATIONS_ADDED=$(comm -23 <(echo "${MIGRATIONS_AFTER}") <(echo "${MIGRATIONS_BEFORE}") \
    | tr '\n' ' ' | sed 's/ $//')

cat > "${STATE_FILE}" <<STATEEOF
# Knecta Update State — written by update.sh, read by rollback.sh
# $(date -u +%Y-%m-%dT%H:%M:%SZ)
UPDATE_TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
FROM_COMMIT="${CURRENT_COMMIT}"
FROM_COMMIT_FULL="${FROM_FULL}"
TO_COMMIT="${NEW_COMMIT}"
TO_COMMIT_FULL="${REMOTE_HEAD}"
MIGRATIONS_ADDED="${MIGRATIONS_ADDED}"
STATEEOF
log "  Update state saved to .update-state"

# -----------------------------------------------
# Step 2: Rebuild Docker images
# -----------------------------------------------
log ""
log "[2/6] Rebuilding Docker images..."
cd "${KNECTA_DIR}"
# Record the source commit in the images (shown on the admin About page)
GIT_SHA=$(git -C "${REPO_DIR}" rev-parse HEAD)
GIT_REF="${BRANCH}"
BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)
export GIT_SHA GIT_REF BUILD_TIME
log "  Building commit ${GIT_SHA} (${GIT_REF}) at ${BUILD_TIME}"
# shellcheck disable=SC2086
docker compose build ${BUILD_FLAGS}
log "  Images rebuilt."

# -----------------------------------------------
# Step 3: Run database migrations
# -----------------------------------------------
log ""
log "[3/6] Running database migrations..."

# Use a temporary container to run migrations (API not restarted yet)
docker compose run --rm -T api npm run prisma:migrate 2>&1 | while read -r line; do
    log "  ${line}"
done
log "  Migrations complete."

# -----------------------------------------------
# Step 4: Restart services
# -----------------------------------------------
log ""
log "[4/6] Restarting services..."

# Recreate only containers whose images changed
# Dependencies (neo4j, sandbox) only restart if their config changed
docker compose up -d
log "  Services restarted."

# Wait for API to be ready
log "  Waiting for API to initialize..."
API_READY=false
for i in $(seq 1 60); do
    if api_get /api/health/live >/dev/null 2>&1; then
        API_READY=true
        break
    fi
    sleep 2
done

if [ "${API_READY}" = "false" ]; then
    log "  WARNING: API health check did not pass within 120 seconds."
    log "  Check logs: docker compose logs api"
    log ""
    log "  To rollback: ./rollback.sh"
fi

# -----------------------------------------------
# Step 5: Update VPS proxy config (if changed)
# -----------------------------------------------
log ""
log "[5/6] Checking proxy configuration..."

if [ "${SKIP_PROXY}" = "true" ]; then
    log "  Skipped (--skip-proxy flag)."
elif [ ! -d "${PROXY_CONF_DIR}" ]; then
    log "  Proxy config directory not found at ${PROXY_CONF_DIR}."
    log "  Skipping proxy update. Update manually if needed."
else
    # Not git-managed: compare against the Knecta repo's copy (git does not
    # update the copy in ${KNECTA_DIR}). Git-managed: conf.d is tracked by the
    # infrastructure repo too, so use the local copy it owns. Either way, if
    # conf.d/knecta.conf already equals the source, nothing is done.
    if [ "${DEPLOY_DIR_GIT}" = "true" ] || [ ! -f "${REPO_DIR}/infra/deploy/knecta.conf" ]; then
        SOURCE_CONF="${KNECTA_DIR}/knecta.conf"
    else
        SOURCE_CONF="${REPO_DIR}/infra/deploy/knecta.conf"
    fi
    # Backup kept outside conf.d so it never shows up there (or gets loaded).
    PROXY_BAK="${KNECTA_DIR}/.knecta.conf.proxy.bak"
    DEST_CONF="${PROXY_CONF_DIR}/knecta.conf"

    if [ ! -f "${SOURCE_CONF}" ]; then
        log "  No knecta.conf in the repo or deploy directory. Skipping."
    elif [ ! -f "${DEST_CONF}" ]; then
        log "  Proxy config not yet deployed. Copying..."
        cp "${SOURCE_CONF}" "${DEST_CONF}"
        log "  Reloading proxy..."
        docker exec proxy-nginx nginx -t 2>&1 && docker exec proxy-nginx nginx -s reload
        log "  Proxy updated."
    elif ! diff -q "${SOURCE_CONF}" "${DEST_CONF}" >/dev/null 2>&1; then
        log "  Proxy config changed. Updating..."
        cp -p "${DEST_CONF}" "${PROXY_BAK}"
        cp "${SOURCE_CONF}" "${DEST_CONF}"
        log "  Testing nginx config..."
        if docker exec proxy-nginx nginx -t 2>&1; then
            docker exec proxy-nginx nginx -s reload
            log "  Proxy reloaded."
        else
            log "  WARNING: nginx config test failed! Restoring previous config."
            cp -p "${PROXY_BAK}" "${DEST_CONF}"
            log "  Check the knecta.conf for errors."
        fi
    else
        log "  Proxy config unchanged. No reload needed."
    fi
fi

# -----------------------------------------------
# Step 6: Verify health
# -----------------------------------------------
log ""
log "[6/6] Verifying services..."
sleep 3

# Check containers
RUNNING=$(docker compose ps --format '{{.Name}}' 2>/dev/null | wc -l)
log "  Containers running: ${RUNNING}"

# Check API health (detailed)
DEPLOY_OK=true
[ "${API_READY}" = "true" ] || DEPLOY_OK=false
if API_STATUS=$(api_get /api/health/ready 2>/dev/null); then
    log "  API health:    OK"
else
    DEPLOY_OK=false
    log "  API health:    WARN (response: ${API_STATUS})"
    log "                 Check: docker compose logs api"
fi

# Check web
WEB_STATUS=$(docker compose exec -T web wget -qO- http://localhost:80/ 2>/dev/null && echo "OK" || echo "FAIL")
if [ "${WEB_STATUS}" != "FAIL" ]; then
    log "  Web health:    OK"
else
    DEPLOY_OK=false
    log "  Web health:    WARN"
    log "                 Check: docker compose logs web"
fi

# Running api must report the commit we just built
RUNNING_SHA=$(running_api_commit || true)
if [ -n "${RUNNING_SHA}" ] && [ "${RUNNING_SHA}" != "${GIT_SHA}" ]; then
    DEPLOY_OK=false
    log "  API commit:    WARN (running $(git -C "${REPO_DIR}" rev-parse --short "${RUNNING_SHA}"), expected ${NEW_COMMIT})"
elif [ -n "${RUNNING_SHA}" ]; then
    log "  API commit:    ${NEW_COMMIT}"
fi

if [ "${DEPLOY_OK}" != "true" ]; then
    log ""
    log "============================================"
    log " Update NOT confirmed: health checks failed."
    log "============================================"
    log ""
    log " The checkout is at ${NEW_COMMIT}, but ${DEPLOYED_FILE##*/} was not updated,"
    log " so the next ./update.sh run will rebuild and retry."
    log " Check logs:  docker compose logs api web"
    log " Roll back:   ./rollback.sh"
    exit 1
fi

# Only now is the new commit considered deployed
echo "${GIT_SHA}" > "${DEPLOYED_FILE}"
log "  Deployed commit recorded in ${DEPLOYED_FILE##*/}"

# Summary
log ""
log "============================================"
log " Update complete!"
log "============================================"
log ""
log " Version:  ${CURRENT_COMMIT} -> ${NEW_COMMIT}"
log " Commits:  ${COMMIT_COUNT}"
log " URL:      https://knecta.marin.cr"
log ""
log " If something went wrong, rollback with:"
log "   cd ${KNECTA_DIR}"
log "   ./rollback.sh               # rollback to previous version"
log "   ./rollback.sh <commit>      # rollback to specific commit"
log ""
log "============================================"
