# Build plan

Target: submit by **26 Dec, 11:59 PM IST**.
Rule for every day: one branch per feature, a PR into `main`, then read every line before stopping.

| Day | Goal | Covers | Done when |
|---|---|---|---|
| **22 Dec** | Plan, architecture, project skeleton | Setup | `/health` and `/docs` run locally |
| **23 Dec** | Database, login and roles, orders, payments, first deploy | M1, M2, M6 | A paid order goes from PLACED to READY on the live link |
| **24 Dec** | Rider locations, dispatch worker, race tests | M3, M4, G1 | Parallel tests show no double assignment |
| **25 Dec** | Live tracking with ETA, AI support | M5, M7 | A customer sees the rider move; support answers match the database |
| **26 Dec** | Simulator, bonus, final docs, submit | G2, bonus | Load test passes on the live link |

## 22 Dec: setup
- [x] Build plan
- [x] Architecture diagrams
- [x] Project skeleton with `/health`, `/docs` and a test

## 23 Dec: orders and payments
- [x] Database schema and migrations
- [x] JWT login, four roles, validation, one error format (M1)
- [x] `POST /api/eval/actors`, enabled by an env flag
- [x] Create order with `Idempotency-Key`; legal status changes only (M2)
- [x] Signed payment webhook; reject forged and replayed events (M6)
- [ ] First deploy, so hosting problems show up early

## 24 Dec: riders and dispatch
- [x] Location pings, nearest-rider search, offline after 60 seconds (M3)
- [x] Dispatch worker: offer, 30-second timeout, next rider (M4)
- [x] Accept an offer safely under parallel requests (M4)
- [x] Retry orders that have no free rider
- [x] Integration tests for dispatch races (G1)

## 25 Dec: tracking and support
- [ ] Live order tracking over SSE, with ETA (M5)
- [ ] `POST /api/support/ask`, answering through tool calls (M7)
- [ ] Delay reasons for ops (M7)

## 26 Dec: prove it and submit
- [ ] Simulator: 200 orders, 100 moving riders (G2)
- [ ] Load test: 100 riders, 300 orders in 2 minutes
- [ ] Bonus: rate limiting first, then batching if time allows
- [ ] README: setup, test logins, feature status, AI usage log
- [ ] Practise the walkthrough questions
- [ ] Open the live link in an incognito window, then submit

## If time runs short
Drop the bonus first, then G2. Mandatory items (M1 to M7) come before everything else.
