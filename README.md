# Tomato Live

Order dispatch and live tracking backend for a food delivery service.

- Live: https://tomato-live-c7wb.onrender.com ([API docs](https://tomato-live-c7wb.onrender.com/docs))
- [PLAN.md](PLAN.md): what gets built each day
- [ARCHITECTURE.md](ARCHITECTURE.md): diagrams, data model and trade-offs

## Run it

Needs Node.js 24 or newer, and Docker for the local database.

```bash
npm install
cp .env.example .env   # then fill in the empty values
npm run db
npm run seed
npm run dev
```

Then open http://localhost:3000/docs for the API docs.

| Command | What it does |
|---|---|
| `npm run db` | Start the local database |
| `npm run migrate` | Apply new database changes |
| `npm run seed` | Create one demo login per role |
| `npm run dev` | Start the server and restart it on changes |
| `npm start` | Start the server |
| `npm run typecheck` | Check types |
| `npm test` | Run the tests (needs the local database) |

Database changes live in [migrations/](migrations/README.md). They also run when the server starts.

## Deploy

Runs on Render's free plan, with a free Supabase database. [render.yaml](render.yaml) holds the settings.

1. Create a Supabase project. Singapore is best, next to the server. Ours is in Tokyo, about 80 ms away,
   so the code makes only one or two trips to the database per request.
2. In Render, choose New > Blueprint and pick this repository.
3. Enter `DATABASE_URL` and `PAYMENT_WEBHOOK_SECRET` when asked. [.env.example](.env.example) explains both.
   Use Supabase's **transaction pooler** (port 6543): it allows many more connections.
4. In GitHub, open Settings > Secrets and variables > Actions > Variables, and add `LIVE_URL`: the
   Render address, without a `/` at the end.

Render stops a free server after 15 minutes without a request. Two things prevent that: the server calls
its own address every 10 minutes, and a [scheduled GitHub job](.github/workflows/keep-awake.yml) calls it too.
Render gives 750 free hours a month and one server needs up to 744, so run no other free server there.

## Demo logins

`customer@tomato.example`, `restaurant@tomato.example`, `rider@tomato.example` and
`admin@tomato.example`, all with the password set in `DEMO_PASSWORD`.

## Status

| Feature | Status |
|---|---|
| M1 Login, roles, validation, errors | Done |
| M2 Orders and status changes | Done |
| M3 Rider locations | Done |
| M4 Dispatch | Done |
| M5 Live tracking | Not started |
| M6 Payment webhook | Done |
| M7 AI support | Not started |
| G1 Dispatch race tests | Done |

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 22 Dec | Claude Code | Drafted the plan, architecture diagrams, project skeleton and first tests |
| 23 Dec | Claude Code | Wrote the database setup, login and roles, test actors, orders, payment webhook and their tests |
| 24 Dec | Claude Code | Wrote rider locations, the dispatch queue and worker, offers, the race tests, the Render setup, and the changes that cut database trips |
