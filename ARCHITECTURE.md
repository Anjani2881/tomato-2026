# Architecture

One Node.js server, one Postgres database. The queue also lives in Postgres.

> Status: design. Features are built from 23 Dec; see [PLAN.md](PLAN.md).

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

## Data model

```mermaid
erDiagram
    USERS ||--o{ ORDERS : places
    USERS ||--o| RIDER_LOCATIONS : "last position"
    ORDERS ||--o{ OFFERS : "offered to riders"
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
| SSE, not WebSocket | Tracking is one-way and works over plain HTTP | Clients can't send on the same connection |
| One server | Simple to deploy and explain | Live events need a shared channel before adding a second server |
