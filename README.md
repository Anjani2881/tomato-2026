# Tomato Live

Order dispatch and live tracking backend for a food delivery service.

- [PLAN.md](PLAN.md): what gets built each day
- [ARCHITECTURE.md](ARCHITECTURE.md): diagrams, data model and trade-offs

## Run it

Needs Node.js 24 or newer.

```bash
npm install
cp .env.example .env
npm run dev
```

Then open http://localhost:3000/docs for the API docs.

| Command | What it does |
|---|---|
| `npm run dev` | Start the server and restart it on changes |
| `npm start` | Start the server |
| `npm run typecheck` | Check types |
| `npm test` | Run the tests |

## Status

Project setup only. No order, rider or payment features yet.

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 22 Dec | Claude Code | Drafted the plan, architecture diagrams, project skeleton and first tests |
