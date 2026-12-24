# Architecture

One Node.js server, one Postgres database. The queue also lives in Postgres.

> Built so far: orders, payments, rider locations and dispatch. Live tracking and AI support are still design; see [PLAN.md](PLAN.md).

## System

```mermaid
flowchart TB
    R[Restaurant] -->|order status| API
    P[Payment provider] -->|signed webhook| API
    C[Customer] -->|place order| API
    D[Rider] -->|ping every 5s| LOC

    subgraph Server[Node.js server]
        API[Order API and AI support]
        LOC[Location ingest]
        W[Dispatch worker]
        RT[Live tracking]
    end

    API -->|order READY| Q
    Q --> W
    API -->|save order| DB
    LOC --> DB

    subgraph PG[Postgres]
        Q[(Job queue)]
        DB[(Orders, offers, locations)]
    end

    W -->|nearest rider, offer| DB
    DB -->|status, location, ETA| RT
    RT -->|SSE| C2[Customer]
```

## Order states

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED: restaurant, only if paid
    ACCEPTED --> READY: restaurant
    READY --> PICKED_UP: assigned rider
    PICKED_UP --> DELIVERED: assigned rider
    PLACED --> CANCELLED
    ACCEPTED --> CANCELLED
    DELIVERED --> [*]
    CANCELLED --> [*]
```

## Dispatch

```mermaid
sequenceDiagram
    participant A as API
    participant Q as Queue
    participant W as Worker
    participant DB as Postgres
    participant R as Rider

    A->>Q: order READY
    Q->>W: dispatch job
    W->>DB: find nearest free rider, save offer
    W->>Q: check again in 30s
    R->>A: accept offer
    A->>DB: lock order and rider, check offer and capacity
    alt still valid
        A-->>R: assigned
    else expired, taken or full
        A-->>R: 409 conflict
    end
    Q->>W: 30s passed, not accepted
    W->>DB: expire offer, try next rider
```

The nearest rider is one who pinged in the last 60 seconds, is within 5 km of the restaurant and has
space. Offers they have not answered yet count as space used. If nobody is free, the worker looks
again after 2 seconds, then less often, and gives up after 30 minutes.

### How double assignment is prevented

| Risk | What stops it |
|---|---|
| Two workers take the same order | `FOR UPDATE SKIP LOCKED`: each job is held by one worker |
| A rider accepts just as the offer times out | Both lock the order first, so one finishes before the other starts |
| A rider accepts too late | The deadline is checked again after getting the lock: `409 OFFER_EXPIRED` |
| A rider accepts many orders at once | Each accept locks the rider, then counts their orders: `409 RIDER_FULL` |
| A bug in the code above | A unique index allows only one open or accepted offer per order |

Locks are always taken in one sequence, order then rider, so two requests cannot wait on each other forever.

### Why dispatch is written in SQL

The server is in Singapore and the database is in Tokyo, about 80 ms apart. Dispatching an order took 9 trips,
and accepting one took 8, holding locks and a connection all that time. Both are now
[database functions](migrations/006_dispatch_functions.sql) with the same steps, in one trip.

Changing a status takes two trips and no lock in between: read the order, then update it only if its status
is still the one that was read. If another request got there first, check again.

Measured with an 80 ms delay, 100 riders and 100 orders in 40 seconds:

| | Before | After |
|---|---|---|
| Orders delivered in the test | 58 | 100 |
| Typical wait for an offer | 29 s | 0.9 s |
| Accepting an offer | 1.9 s | 0.16 s |

### How location writes scale

Each ping replaces one row, so the table has one row per rider and never grows. It is also `UNLOGGED`:
Postgres skips the crash log, which makes writes cheaper. After a database crash the table is empty until
the next pings arrive, 5 seconds later. The next step would be to collect pings in memory and save them
in one query every second, and after that to move positions to Redis.

## Data model

```mermaid
erDiagram
    USERS ||--o{ ORDERS : places
    USERS ||--o| RIDER_LOCATIONS : "last position"
    ORDERS ||--o{ OFFERS : "offered to riders"
    ORDERS ||--o| DISPATCH_JOBS : "waiting for a rider"
    USERS ||--o{ OFFERS : receives
    ORDERS ||--o{ PAYMENT_EVENTS : "paid by"
    ORDERS ||--o{ ORDER_EVENTS : history

    USERS {
        uuid id PK
        text role
        int capacity "riders only"
    }
    RIDER_LOCATIONS {
        uuid rider_id PK
        geography position
        timestamptz updated_at
    }
    ORDERS {
        uuid id PK
        uuid customer_id FK
        uuid restaurant_id FK
        uuid rider_id FK
        text status
        text idempotency_key "unique per customer"
        timestamptz paid_at
    }
    OFFERS {
        uuid id PK
        uuid order_id FK
        uuid rider_id FK
        text status
        timestamptz expires_at
    }
    DISPATCH_JOBS {
        uuid order_id PK
        timestamptz run_at "when to look next"
    }
    PAYMENT_EVENTS {
        text id PK "blocks replays"
        uuid order_id FK
    }
    ORDER_EVENTS {
        uuid order_id FK
        text status
        timestamptz created_at
    }
```

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Postgres for data and queue | One system to run; row locks prevent double assignment | Slower than Redis at very high ping rates |
| Keep only each rider's last position | One small row per rider, fast nearest search | No route history |
| The worker checks the queue every second | Simple, and nothing is missed after a restart | Up to a second of delay |
| Stop looking for a rider after 30 minutes | Old orders don't take riders from new ones | Someone must handle those orders by hand |
| SSE, not WebSocket | Tracking is one-way and works over plain HTTP | Clients can't send on the same connection |
| Free hosting, kept awake by regular calls | Costs nothing, and dispatch keeps running | If it ever does stop, waking up takes about a minute |
| Dispatch in database functions | One trip, so locks are held for a moment | The logic is in SQL, and changing it needs a migration |
| One server | Simple to deploy and explain | Live events need a shared channel before adding a second server |
