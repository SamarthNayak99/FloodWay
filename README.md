# FloodWay

FloodWay is a flood response training exercise set in Kuttanad, Kerala. A coordinator has two trucks, 120 water kits and three requests. One road observation can invalidate a delivery while a truck is already on the move.

**Training only.** The people, requests, vehicles, road network and water signals are simulated. The landscape and tour map are fictional. Do not use FloodWay for navigation or emergency dispatch.

![Interactive map and delivery queue on the FloodWay welcome screen](docs/product/welcome.webp)

## Try it without a database

With Node 24 installed, build the standalone five-step tour from the repository root.

```sh
npm ci --prefix apps/console
npm run sample --prefix apps/console
```

Open `apps/console/dist-sample/FloodWay_Preview.html` in a browser. All fonts, illustrations and interactions are bundled. Select a destination, compare the route before and after the warning, or start the guided tour. This file has no login or API connection.

## Run the full exercise

Use Python 3.12, uv, Node 24 and a local PostgreSQL instance with PostGIS available. The database account needs permission to create the extension or a database with PostGIS already installed.

```sh
make setup doctor frontend
createdb floodway_demo
export DATABASE_URL=postgresql+psycopg://localhost/floodway_demo
```

Set `FLOODWAY_TOKENS` to a private JSON object mapping each participating role to a unique printable ASCII token of at least 32 characters without spaces. For a disposable exercise, the following example writes the credentials to a private temporary directory outside the repository. Use that file only to copy a role's token into its sign-in form. Keep the tokens out of logs and screenshots.

```sh
session_dir=$(mktemp -d)
.venv/bin/python - > "$session_dir/roles.json" <<'PY'
import json, secrets
from apps.api.domain import Role
print(json.dumps({r: secrets.token_urlsafe(32) for r in Role}, indent=2))
PY
export FLOODWAY_TOKENS="$(cat "$session_dir/roles.json")"
make demo
```

Open [the console](http://127.0.0.1:8000) and select **Sign in**. The server migrates and seeds the database once. Restarting it keeps the existing journal. Stop the server and remove the temporary role file after the exercise. Use a separate empty database for a fresh scenario. The server binds to loopback.

| Role | Exercise |
| --- | --- |
| Coordinator | Plan East hall with Truck 1, approve the 18-minute route, then follow the hold and replan. |
| Analyst | In a second tab, advance the exercise by 60 minutes. Review the short road and import its water warning. |
| Inspector | Inspect a directed road and record a verification or warning with a reason. |
| Authority | Close or withdraw a closure. Withdrawal leaves the road under review. |
| Driver | Use the Android field app for departure, checkpoints, reports, receipts and outbox recovery. The web view shows assigned trips. |

![Operations at revision five with an 80-kit hold and a 34-minute alternative](docs/product/operations.webp)

The map can switch between light and dark under **Layers**. The location directory also exposes roads and truck positions. On a phone, switch between Queue, Map and Details. An alternative route is a preview. Planning always uses the first eligible server route.

**Fleet** compares priority-first and nearest-first allocations without reserving stock. **Review** shows a selected revision and exports accessibility history. The JSON report labels the current analysis and historical snapshot separately. **Atlas** accepts optional [local map packs](docs/atlas.md) and cannot approve roads.

## Field app and partial receipts

The Expo app in `apps/field` uses `EXPO_PUBLIC_API_URL`, defaulting to the loopback demo. For an Android device with USB debugging and an authorized development machine, use `adb reverse tcp:8000 tcp:8000` to forward the loopback API. Start Metro with `npm run start --prefix apps/field` and open a compatible Expo client. Only use fictional evidence. The default driver is assigned to `truck-1`. Set `FLOODWAY_DRIVER_TRUCK` on the server to change that assignment.

Departure and movement require an online server response. A receipt saved offline remains pending until accepted. Reconnect with the same endpoint and token to reopen the outbox. Review conflicts before resubmitting.

Set `FLOODWAY_CUSTODY=1` **before the first seed of a new exercise** to opt into truck custody. After receiving 70 of 80 kits, 10 remain reserved on the truck. The driver can acknowledge the remaining load at the destination. An exceptional loss requires a confirmed reason and creates a linked request. A return requires a confirmed depot position. Existing journals keep their original policy.

## Verification and rollback

Start with an empty, disposable, loopback test database. Never reuse the exercise database. These tests create and remove tables, create temporary databases and use the matching PostgreSQL client tools. Set `CHROMIUM_PATH` to an installed Chromium executable or install Playwright Chromium.

```sh
createdb --template=template0 floodway_test
export TEST_DATABASE_URL=postgresql+psycopg://localhost/floodway_test
make check e2e field-test recovery
```

Run `uv sync --locked --extra research` and `make check` to include the synthetic model smoke test. The private paired data evaluation and the Android emulator run are separate checks. See [acceptance cases](docs/product/acceptance.md) and the [API schema](contracts/openapi.json).

For an interface rollback, use [the previous console](http://127.0.0.1:8000/?classic=1) with the same server. Return to the current console for custody reconciliation. Preserve the application version, exercise database and policy together when restoring an archive. The service is designed for a single supervised drill with one token per role. An operational deployment would require individual accounts, reviewed data, retention controls and independent validation.
