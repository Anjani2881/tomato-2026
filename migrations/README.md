# Database migrations

Every database change is a `.sql` file in this folder.

| File | What it does |
|---|---|
| `001_users.sql` | PostGIS and users |
| `002_orders.sql` | Orders and their history |
| `003_payments.sql` | Payments |
| `004_rider_locations.sql` | Last position of each rider |
| `005_dispatch.sql` | Dispatch queue and offers |
| `006_dispatch_functions.sql` | Dispatch and accepting offers, each in one trip |

## Add a change

1. Create the next numbered file, such as `007_ratings.sql`.
2. Run `npm run migrate`, or just start the server.

Never edit a file that has already run on a shared database. It won't run again, so add a new file instead.

## How it works

Files run in name order, each one once. The `schema_migrations` table remembers which have run.
They run in one transaction, so if one fails, none of that run is saved.
