# Self-hosted upgrade procedure

This is the single ordered procedure for upgrading a self-hosted Open3DFarmManager deployment. Follow the steps in order. Steps 1 and 2 are isolated and do not touch the live installation; steps 3 to 6 do.

## Before you start

- Use a complete deployment Compose file that defines the `postgres`, `connector`, and application services. The database-only Compose file in this repository is not enough.
- Every data mount must be an explicitly named volume. Keep the same Compose project name, environment file, and volume names across releases.
- Keep credentials and deployment files outside this repository (for example under `/private`).
- The application image must interpolate `${O3DFM_VERSION}` and forward `${NUXT_DATABASE_MIGRATIONS}` into its environment. Use immutable release tags.
- Configure `/readyz` to validate database readiness. Readiness must return `checks.database=ok`.
- Pause application writers before step 4. Do not run concurrent upgrades, and do not edit deployment configuration during an upgrade.

Tools used in this procedure: Node.js and pnpm at the project's pinned versions, Docker with Compose and Buildx, and `pg_dump` / `pg_restore` available to the operator.

## Entry points

| Script                                  | Use it?                                                                     | Purpose                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `scripts/self-host-upgrade.ts`          | **Yes, for production upgrades.**                                           | Operator CLI. Validates the deployment, takes a backup, pulls, starts and waits for readiness.                   |
| `scripts/self-host/upgrade.ts`          | No. It is a library module.                                                 | Exports the `upgrade()` function that the CLI calls. It has no command-line entry point; do not run it directly. |
| `scripts/self-host/rehearse-upgrade.ts` | Yes, step 2.                                                                | Isolated rehearsal against a disposable PostgreSQL 17 database. Never touches the live deployment.               |
| `scripts/connector-config-migrate.ts`   | Yes, step 3, only if the Connector runtime config needs a schema migration. | Migrates one Connector runtime config file to the current schema in place.                                       |
| `scripts/connector-config-backup.ts`    | Used by the real rehearsal; optional for operators.                         | Validates and copies Connector configuration files for backup and restore.                                       |

## 1. Dry-run the upgrade plan

Create the backup directory first. Choose a new backup filename; existing files are never overwritten. Reserve at least 1 GiB, plus enough space for the database dump and the image layers.

```sh
node scripts/self-host-upgrade.ts --version v2 --compose /private/deploy.yml --backup /private/backups/pre-v2.dump --dry-run
```

The dry run validates the version, the paths, and that the readiness URL uses loopback. It prints the plan (preflight, backup, pull, start with migrations, readiness wait) and does not contact Docker.

## 2. Rehearse the upgrade in isolation

Take a PostgreSQL custom-format backup of the current database (`pg_dump -Fc`), then rehearse against the immutable image of the target version:

```sh
export O3DFM_REHEARSAL_IMAGE=registry.example.org/open3dfarmmanager:v2
node scripts/self-host/rehearse-upgrade.ts --backup /private/backups/pre-v2.dump --to v2
# --image registry.example.org/open3dfarmmanager:v2 overrides the environment variable.
```

Requirements and behaviour:

- The image tag must equal `--to`. The backup must be a `pg_dump -Fc` file (it must start with `PGDMP`). Use only trusted backups: the restore executes SQL in the disposable database.
- The image must follow the contract in `apps/farm/Dockerfile`: it starts the application, contains its own migrations, and accepts `NUXT_DATABASE_ENABLED`, `NUXT_DATABASE_DATABASE_URL`, and `NUXT_DATABASE_MIGRATIONS=apply`. The rehearsal does not use the checkout's migration code to simulate another version.
- The command creates a private Compose project `o3dfm-rehearse-<UUID>` with PostgreSQL 17 on an internal network with no published ports. It does not read the production Compose file, mount the backup, or mount existing volumes, and it does not start the Connector.
- The backup is read into memory and piped to `pg_restore --exit-on-error --no-owner --no-acl`. Reserve enough RAM for the file and enough disk for the restored data and images.
- Docker must be running and able to obtain both images. Images already fetched stay in Docker for reuse.
- After the restore, the rehearsal counts rows in every non-system table and computes a SHA-256 over the `farm.configuration_*` records, ordered by JSON content. It then starts the new image with migrations enabled, waits for readiness, stops the application, and reads the same data again. `public.open3dfarm_migrations` is excluded because the upgrade changes its history.
- The JSON report contains counts, mismatches, and checksums. It contains no configuration records.
- Tables that are new and empty do not change the configuration checksum. A lost table, a changed count for an existing table, or a changed configuration checksum makes the command exit with code 1. Review intentional changes yourself; the rehearsal never approves them.
- The command always removes its own volume and network, including after a failed restore or migration. If cleanup fails, it exits with code 1 and reports the project name and the retained manifest. Recover only with that exact project and manifest:

  ```sh
  docker compose --project-name <reported-project> -f <reported-manifest> down --volumes --remove-orphans
  ```

  Never use the production Compose file for this recovery.

What the rehearsal does not prove: production permissions, private Connector files, hardware, or printer commands. A single-database dump does not include PostgreSQL global roles; a missing role makes the restore or migration fail, which is the intended outcome.

## 3. Migrate the Connector runtime config (only if required)

Run this step only when the target release requires a newer Connector runtime config schema. Test it on a copy first, because the script rewrites its file in place:

```sh
cp /private/connector/runtime.json /private/connector/runtime.copy.json
node scripts/connector-config-migrate.ts /private/connector/runtime.copy.json
```

Behaviour:

- The script takes exactly one argument: the runtime config path. It reads a private JSON file (limited to 64 KiB) and migrates it to the current schema.
- If the file is not already at the current schema version, the migrated content is written to a temporary file with mode `0600`, the original is copied to `<path>.bak` (or `<path>.<UUID>.bak` if that name exists), and the temporary file is renamed over the original. Existing backups are never overwritten.
- On success it prints nothing and exits with code 0. On failure it prints a short error message and exits with code 1.

If the migration is needed, run it on the live file during the paused-writer window, with the Connector stopped, and keep the `.bak` file. If the upgrade later fails, restore the original Connector config from `.bak` together with the database restore in the rollback section.

## 4. Run the upgrade

Confirm writers are paused, then run the upgrade:

```sh
node scripts/self-host-upgrade.ts --version v2 --compose /private/deploy.yml --backup /private/backups/pre-v2.dump
```

The command, in order:

1. Renders the Compose configuration and checks that the application service uses an image tagged with `--version` and has `NUXT_DATABASE_MIGRATIONS=apply`. It sets `O3DFM_VERSION` and `NUXT_DATABASE_MIGRATIONS=apply` for every Compose call.
2. Records the named volumes used by the `postgres` and `connector` services. The Connector's data directory must be a named volume mounted at the path given by its `--data-dir` argument.
3. Checks that at least 1 GiB is free on the backup directory's filesystem.
4. Dumps PostgreSQL with `pg_dump -Fc` from inside the `postgres` service into the backup file. The file is created exclusively with mode `0600`.
5. Renders the configuration again and refuses to continue if the volume names changed.
6. Pulls images, starts services with `up -d`, and polls `/readyz` for up to about one minute.

Behaviour to know:

- The command never removes volumes, and it refuses any `down` or `-v` Compose invocation.
- The Connector data stays in its existing volume.
- Command stderr and the rendered environment are not printed.
- On success it prints `Upgrade ready; backup retained`. Keep the backup.

## 5. Verify the result

- Confirm `/readyz` returns `checks.database=ok` through the access path your operators use.
- Compare row counts and Connector configuration with the rehearsal report, using the same checks as step 2 where possible.
- Reopen application access only after readiness passes.

## 6. Roll back on failure

On failure, execution stops. Do not delete the backup or any volume.

1. Stop application writers.
2. Select the previous release in the Compose file (its immutable tag). Do not edit other deployment configuration.
3. If you migrated the Connector config in step 3, restore the original file from its `.bak` copy.
4. Restore the dump with `pg_restore` into the dedicated database, following your database administrator procedure.
5. Start the previous release and verify `/readyz` before reopening access.

A failed dump may leave a partial file. Never treat it as a confirmed backup. Restoring discards writes made after the backup, so coordinate downtime and keep forensic copies of the current volumes and logs before you restore.

## Last recorded real rehearsal (15 Nov 2026)

The real rehearsal is opt-in and does not run in `check:all`:

```sh
pnpm run test:upgrade-rehearsal                       # reports skip; does not access Docker
OPENFARM_DOCKER_REHEARSAL=1 pnpm run test:upgrade-rehearsal
```

Requirements: the project's Node and pnpm versions, Docker with Compose and Buildx, and at least 10 GiB free. The test builds `origin/main~1` and `HEAD` from Git revisions, records the full SHAs, and uses unique tags. The previous reference must be an ancestor of the checkout. It does not use production services.

The test creates an account, a farm, and the owner membership through the normal `/api/auth/bootstrap` endpoint of the previous release. For the writers, it calls the backup and upgrade path in `scripts/self-host/upgrade.ts` and checks readiness and counts before and after. The images are local: the pull step checks that they exist and does not query a registry. The custom-format dump is also restored into another disposable database, and its snapshot is compared with the original.

A separate volume holds a private v1 Connector collection file without real credentials. `scripts/connector-config-backup.ts` validates and copies that file for backup and restore; the test compares bytes and SHA-256 after recreating services with the current image. That service is passive: the test proves configuration persistence only, without starting collection or connecting to printers. It does not prove hardware or firmware upgrades.

Each run uses its own project, internal network, volumes, tags, and BuildKit builder. Cleanup removes the services, volumes, network, tags, and builder, even on failure. It never runs a global prune. Logs and the `baseline.json`, `report.json`, and `cleanup.json` reports are written to a private directory outside the checkout; the path is printed. Set `OPENFARM_REHEARSAL_EVIDENCE` to choose that directory. If cleanup fails, the manifest is retained and the test fails.

Recorded run on this environment (OrbStack Docker): previous revision `bdeba78d49fc46b724f2922c5969712edd3a188b` (`origin/main~1`) and current revision `8ed8e3d8004d5fd6e1ba94c903bbe5daa014472a`, both built with the product Dockerfile on PostgreSQL 17. All 27 existing tables kept their counts (one account, one credential, one farm, one owner membership, one session, two authentication rate-limit records, one watermark; the rest were empty). The dump restored successfully into a second disposable database. Connector collection v1 configuration kept SHA-256 `29fd631b5dd188ab0ae48d8109cb75b44ef4cce3edb202b42ece82b080fa3c06`, and the restore produced identical bytes. This result applies only to these revisions and this data; it does not cover every older version or real production configuration.
