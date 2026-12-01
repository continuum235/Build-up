# Build-up Backend — Interview-Ready Notes

## 1. One-minute project summary

Build-up is a two-sided worker marketplace backend. A hirer can publish a job for a skilled worker, and a worker can discover, reject, or accept that job. Once a worker is engaged, both parties can communicate, complete or cancel the engagement, and leave reviews for each other.

The backend is implemented as a TypeScript REST API with a WebSocket channel for real-time chat. It uses Clerk for identity and token verification, PostgreSQL for durable transactional data, Prisma as the data-access layer, Zod for request validation, and Docker for deployment.

The most important business rule is that accepting a job is a concurrency-sensitive operation. The implementation updates the job's filled position count and creates the engagement in one database transaction, with a partial unique index ensuring that a worker cannot have two active engagements at the same time.

## 2. Problem statement

Small businesses, households, and other hirers often need reliable local workers for categories such as plumbing, electrical work, cleaning, driving, gardening, or carpentry. Workers, meanwhile, need a simple way to discover relevant work and decide which opportunities to accept.

The problem is not just job listing. A useful marketplace must also provide:

- Separate experiences and permissions for hirers and workers.
- Structured job information: category, location, budget type, minimum wage, experience, dates, and number of positions.
- Reliable acceptance of a limited number of positions, even when multiple users accept at nearly the same time.
- A record of the engagement lifecycle: active, completed, or cancelled.
- Direct communication tied to a particular job and worker.
- Trust signals through reviews after successful completion.
- Authentication, validation, authorization, abuse protection, and safe data access.

Without these controls, a simple CRUD application can oversubscribe a job, allow users to modify someone else's data, expose private conversations, or create inconsistent engagement records.

## 3. Proposed solution

Build-up models the marketplace around a clear domain workflow:

1. A user signs in through Clerk and is synchronized into the application's `User` table.
2. The user selects one role: `HIRER` or `WORKER`. The role is locked after selection.
3. A hirer creates a job with validated category, location, dates, budget, minimum wage, and position count.
4. Workers browse paginated jobs, filter by status/category/location, and optionally sort jobs by proximity to their city.
5. A worker rejects a job or accepts it. Rejection is persisted so the job does not keep appearing to that worker.
6. Acceptance runs transactionally. It increments `filledCount`, changes the job to `FILLED` when all positions are occupied, and creates an `ACTIVE` engagement.
7. The hirer and worker can create or reuse one conversation for the job-worker pair, exchange messages through REST, and receive new messages through WebSockets.
8. Either participant can complete or cancel the engagement. Cancellation decrements the filled count and can reopen a filled job.
9. After completion, each participant can submit one review for the other participant.

This keeps the initial product focused on the core marketplace loop while leaving room for payments, notifications, search, dispute handling, and operational tooling later.

## 4. High-level architecture

```mermaid
flowchart LR
    Client[Web or mobile client]
    Auth[Clerk identity provider]
    API[Express + TypeScript API]
    MW[Security and request middleware\nHelmet | CORS | rate limit | JSON limit]
    Routes[REST routes and controllers]
    Domain[Domain services\nengagement and cancellation transactions]
    ORM[Prisma Client\nNeon adapter]
    DB[(PostgreSQL / Neon)]
    WS[WebSocket server\n/ws + Clerk token verification]
    Memory[In-process socket registry]

    Client -->|HTTPS + Clerk token| API
    Client -->|WebSocket auth token| WS
    Auth -.->|issue and verify identity tokens| API
    Auth -.->|verify WebSocket token| WS
    API --> MW --> Routes
    Routes --> Domain
    Routes --> ORM
    Domain --> ORM
    ORM --> DB
    WS --> DB
    WS --> Memory
    API -.->|broadcast persisted message| WS
    WS -->|real-time message| Client
```

### Current deployment shape

The application is a modular monolith: one Node.js process serves HTTP and WebSocket traffic and uses one PostgreSQL database. This is a good first architecture because the domain is still evolving and important workflows can use local module boundaries and database transactions without distributed coordination.

The Docker image uses Node 22, installs dependencies, generates the Prisma client, compiles TypeScript, removes development dependencies, and starts `dist/server.js` on port 3000.

## 5. High-level design (HLD)

### Components

| Component | Responsibility | Current implementation |
|---|---|---|
| Client | Sign in, onboarding, job discovery, engagement, chat, reviews | External web/mobile client |
| Clerk | User identity, sessions, access-token issuance | `@clerk/express`, `@clerk/backend` |
| Express API | HTTP transport and routing | `src/server.ts`, `src/routes` |
| Auth middleware | Require a valid authenticated request | `requireAuth` and Clerk middleware |
| Role middleware | Enforce `HIRER`/`WORKER` access | `requireRole` |
| Controllers | Parse input, authorize resource access, return HTTP responses | `src/controllers` |
| Domain services | Protect multi-step business invariants | `engagement.service.ts`, `cancel.service.ts` |
| Prisma | Typed queries, relations, transactions, migrations | `src/lib/prisma.ts`, `prisma/` |
| PostgreSQL | Source of truth for users, jobs, engagements, messages, and reviews | Neon-compatible PostgreSQL |
| WebSocket server | Authenticated real-time delivery for chat | `src/realtime/ws.ts` |

### Main data model

- `User`: application profile, Clerk identity mapping, role, onboarding details, skills, and location.
- `Job`: a hirer-created opportunity, its budget, category, location, dates, status, and capacity.
- `Engagement`: the relationship between one worker and one job; has `ACTIVE`, `COMPLETED`, or `CANCELLED` state.
- `JobDismissal`: records that a worker rejected a job; unique per worker/job pair.
- `Conversation`: one conversation per job/worker pair, connecting the hirer and worker.
- `Message`: messages belonging to a conversation.
- `Review`: a rating and optional comment linked to a completed engagement, author, subject, and job.

Foreign keys and cascading deletes maintain referential integrity. Indexes exist on common lookup fields such as job status/category/location, engagement worker/job/status, conversation participants, and message conversation ID.

### Important state transitions

```text
Job: OPEN -> FILLED       when filledCount reaches positions
Job: FILLED -> OPEN       when an active engagement is cancelled
Job: OPEN -> CLOSED       when a hirer closes it

Engagement: ACTIVE -> COMPLETED
Engagement: ACTIVE -> CANCELLED
```

The API does not allow a client to directly force a job to `FILLED`; that state is derived from successful acceptance. A job with active engagements cannot be deleted.

### Detailed architecture diagram

The following diagram shows the logical layers and the direction of responsibility. The client never talks directly to PostgreSQL. All writes pass through authentication, validation, authorization, and the application service/controller layer.

```mermaid
flowchart TB
    subgraph Users[Marketplace users]
        H[Hirer]
        W[Worker]
    end

    subgraph Edge[Application edge]
        HTTPS[HTTPS requests]
        Socket[WebSocket connection /ws]
        Clerk[Clerk authentication]
    end

    subgraph App[Build-up Node.js application]
        Bootstrap[server.ts\nExpress bootstrap]
        Security[Helmet\nCORS\nJSON body limit\nRate limiter]
        AuthMW[Clerk middleware\nrequireAuth]
        RoleMW[requireRole\nHIRER or WORKER]

        subgraph API[API modules]
            AuthAPI[Auth and profile]
            JobAPI[Jobs and worker actions]
            EngagementAPI[Engagements and reviews]
            ConversationAPI[Conversations and messages]
        end

        Services[Domain services\nacceptance transaction\ncancellation transaction]
        WS[WebSocket handler\nClerk token verification\nheartbeat]
    end

    subgraph Data[Data layer]
        Prisma[Prisma Client\nNeon adapter]
        Postgres[(PostgreSQL / Neon)]
        SocketMap[(In-memory user-to-socket map)]
    end

    H --> HTTPS
    W --> HTTPS
    H --> Socket
    W --> Socket
    HTTPS --> Bootstrap --> Security --> AuthMW --> RoleMW --> API
    Socket --> WS
    Clerk -.-> AuthMW
    Clerk -.-> WS
    JobAPI --> Services
    EngagementAPI --> Services
    AuthAPI --> Prisma
    JobAPI --> Prisma
    EngagementAPI --> Prisma
    ConversationAPI --> Prisma
    Services --> Prisma
    Prisma --> Postgres
    WS --> Postgres
    WS --> SocketMap
    ConversationAPI -. persisted message event .-> WS
    WS -. real-time message .-> H
    WS -. real-time message .-> W
```

### Deployment architecture

```mermaid
flowchart LR
    Internet[Internet]
    CDN[CDN or reverse proxy\nTLS termination\noptional compression]
    LB[Load balancer]
    API1[Build-up API instance 1\nHTTP + WebSocket]
    API2[Build-up API instance 2\nHTTP + WebSocket]
    Redis[(Redis Pub/Sub\nrecommended for multi-instance chat)]
    DB[(Managed PostgreSQL / Neon)]
    Clerk[Clerk]
    Logs[Logs, metrics, traces\nand alerting]

    Internet --> CDN --> LB
    LB --> API1
    LB --> API2
    API1 --> DB
    API2 --> DB
    API1 -. chat events .-> Redis
    API2 -. chat events .-> Redis
    API1 -. verify tokens .-> Clerk
    API2 -. verify tokens .-> Clerk
    API1 --> Logs
    API2 --> Logs
```

In the current repository, there is one application process and the socket registry is local memory. The second diagram is the target deployment shape when horizontal scaling is required. Redis is marked as recommended rather than implemented because the current `userSockets` map is process-local.

### Entity relationship diagram

```mermaid
erDiagram
    USER ||--o{ JOB : creates
    USER ||--o{ ENGAGEMENT : accepts
    JOB ||--o{ ENGAGEMENT : has
    USER ||--o{ JOB_DISMISSAL : rejects
    JOB ||--o{ JOB_DISMISSAL : receives
    JOB ||--o{ CONVERSATION : relates_to
    USER ||--o{ CONVERSATION : hirer
    USER ||--o{ CONVERSATION : worker
    CONVERSATION ||--o{ MESSAGE : contains
    USER ||--o{ MESSAGE : sends
    ENGAGEMENT ||--o{ REVIEW : enables
    USER ||--o{ REVIEW : authors
    USER ||--o{ REVIEW : receives
    JOB ||--o{ REVIEW : receives

    USER {
        string id PK
        string clerkId UK
        string email UK
        enum role
        string city
        boolean onboardingComplete
    }
    JOB {
        string id PK
        string hirerId FK
        enum status
        enum category
        decimal budget
        int positions
        int filledCount
    }
    ENGAGEMENT {
        string id PK
        string workerId FK
        string jobId FK
        enum status
        string cancellationReason
    }
    JOB_DISMISSAL {
        string id PK
        string workerId FK
        string jobId FK
    }
    CONVERSATION {
        string id PK
        string jobId FK
        string hirerId FK
        string workerId FK
    }
    MESSAGE {
        string id PK
        string conversationId FK
        string senderId FK
        string content
    }
    REVIEW {
        string id PK
        string engagementId FK
        string authorId FK
        string subjectId FK
        int rating
    }
```

### Code organization

```text
src/
├── server.ts                    # Process bootstrap, middleware, health, shutdown
├── routes/                      # URL-to-controller mapping
├── controllers/                 # HTTP input, authorization, response formatting
├── services/                    # Multi-step business workflows and transactions
├── middleware/                  # Authentication, role checks, validation helpers
├── realtime/ws.ts               # WebSocket authentication and message fan-out
├── lib/prisma.ts                # Prisma + Neon database client
├── lib/clerk.ts                 # Clerk backend client
├── data/cities.ts               # Supported cities and proximity ordering
└── types/express.d.ts           # Express request type extensions

prisma/
├── schema.prisma                # Models, relations, enums, indexes
└── migrations/                  # Versioned database changes
```

This separation keeps transport concerns out of critical business logic. For example, the acceptance service does not know whether it was called by a REST controller, a future admin tool, or a background workflow.

### Request flow: worker accepts a job

```mermaid
sequenceDiagram
    participant W as Worker client
    participant A as Express API
    participant R as Role middleware
    participant S as Engagement service
    participant D as PostgreSQL

    W->>A: POST /jobs/{jobId}/accept
    A->>R: Verify Clerk session and WORKER role
    R->>A: Attach current application user
    A->>S: acceptJobForWorker(workerId, jobId)
    S->>D: Begin transaction
    S->>D: Check active engagement and dismissal
    S->>D: Conditional atomic job capacity update
    D-->>S: Update succeeds or returns no row
    S->>D: Create ACTIVE engagement
    S->>D: Commit transaction
    S-->>A: Engagement or business error
    A-->>W: 201, 404, or 409 response
```

The conditional update only succeeds while the job is `OPEN` and `filledCount < positions`. The database transaction prevents a partial update. The partial unique index `Engagement_one_active_per_worker` provides a database-level guarantee that a worker has at most one active engagement, even if two requests race.

### Request flow: chat

1. A participant creates or finds a conversation using the job and worker identity.
2. The REST endpoint checks that the caller is the hirer or worker for that conversation.
3. A message is validated and persisted before it is broadcast.
4. A WebSocket client connects to `/ws`, sends a Clerk token in an `auth` message, and is registered under the internal user ID.
5. The server broadcasts the persisted message to online participants. REST remains the durable fallback for history and reconnects.

### End-to-end user journey

```mermaid
flowchart TD
    Start([User signs in]) --> Sync[POST /auth/sync]
    Sync --> Role{Role selected?}
    Role -->|No| Onboard[PATCH /users/me\nprofile and role onboarding]
    Role -->|Yes| Browse[Browse jobs]
    Onboard --> Browse
    Browse --> Decision{Worker or hirer?}
    Decision -->|Hirer| Publish[POST /jobs]
    Publish --> Manage[GET /hirers/me/jobs\nmanage candidates]
    Decision -->|Worker| Choose{Accept or reject?}
    Choose -->|Reject| Dismiss[POST /jobs/:jobId/reject]
    Dismiss --> Browse
    Choose -->|Accept| Engage[POST /jobs/:jobId/accept]
    Manage --> Chat[Create/find conversation]
    Engage --> Chat
    Chat --> Message[REST message persisted\nWebSocket notification]
    Message --> Finish{Work finished?}
    Finish -->|Cancel| Cancel[PATCH /engagements/:id\nCANCELLED]
    Finish -->|Complete| Complete[PATCH /engagements/:id\nCOMPLETED]
    Complete --> Review[POST /engagements/:id/review]
```

### Detailed acceptance algorithm

The acceptance operation is the central correctness problem in this application:

1. The role middleware guarantees that only a worker can call the endpoint.
2. The service starts a Prisma transaction.
3. It checks whether the worker already has an `ACTIVE` engagement.
4. It checks whether the worker has already rejected this job.
5. It executes a conditional update on the job:

   ```sql
   UPDATE "Job"
   SET "filledCount" = "filledCount" + 1,
       "status" = CASE
         WHEN "filledCount" + 1 >= "positions" THEN 'FILLED'
         ELSE "status"
       END
   WHERE "id" = $jobId
     AND "status" = 'OPEN'
     AND "filledCount" < "positions";
   ```

6. If no row is updated, the service distinguishes between a missing job, a closed job, and a full job and returns a suitable error.
7. If capacity was reserved, the service creates the `ACTIVE` engagement inside the same transaction.
8. If the engagement insert violates a uniqueness constraint, the transaction fails instead of leaving an incremented `filledCount` without an engagement.
9. The transaction commits and the API returns `201 Created`.

This is stronger than checking capacity in application code and then incrementing later because the database evaluates the condition at write time. The database constraint remains the final line of defense.

### Detailed cancellation algorithm

1. Load the engagement and its job owner.
2. Return `404` if the engagement does not exist.
3. Return `409` if it is not currently `ACTIVE`.
4. Verify that the caller is either the worker or the hirer.
5. Update the engagement using `WHERE id = ... AND status = 'ACTIVE'`.
6. If cancelled, decrement `filledCount` using `GREATEST(filledCount - 1, 0)`.
7. Reopen the job only when its current status is `FILLED`.
8. Commit both changes together.

This prevents a repeated cancellation request from decrementing capacity twice and keeps the job and engagement states synchronized.

## 6. Why this technology stack?

### TypeScript and Node.js

TypeScript catches invalid shapes and mismatched domain values during development while keeping the team in one language across a likely JavaScript/TypeScript client and backend. Node.js is a good fit for an I/O-heavy API with database calls and many concurrent chat connections.

### Express

Express is small, familiar, and gives direct control over middleware, routing, error handling, and WebSocket attachment. That makes the service easy to explain and extend while the domain is still being validated.

### PostgreSQL

The system has relational data and strong invariants: jobs belong to hirers, engagements connect users and jobs, reviews depend on completed engagements, and capacity must be consistent. PostgreSQL gives foreign keys, transactions, unique constraints, partial indexes, enums, and reliable concurrent updates.

### Prisma

Prisma provides typed models and relations, readable queries, migrations, and transaction support. It reduces stringly typed SQL for ordinary operations while still allowing targeted raw SQL where an atomic conditional update is the clearest solution.

### Neon serverless adapter

The Neon adapter supports a managed PostgreSQL deployment with serverless-friendly connectivity. It reduces database operations work for an early-stage product and fits container/serverless deployment options.

### Clerk

Authentication is security-sensitive and is better delegated to a specialized identity provider than implemented from scratch. Clerk handles user identity and token lifecycle; the application stores only the provider mapping plus marketplace-specific profile and role data.

### Zod

Zod validates untrusted JSON at the API boundary and provides useful field-level errors. It also expresses domain rules such as valid categories, date formats, positive values, and `budget >= minWage × positions`.

### WebSocket (`ws`)

REST is appropriate for durable commands and history; WebSockets reduce latency for new chat messages. The current design uses both, which gives real-time UX without making the WebSocket connection the source of truth.

### Helmet, CORS, rate limiting, and Docker

Helmet adds secure HTTP headers, CORS restricts browser origins, rate limiting reduces abuse, and Docker makes the runtime reproducible across development, CI, and deployment.

## 7. How the project is implemented

### Application bootstrap

`src/server.ts` loads environment variables, configures Helmet, CORS, JSON body limits, Clerk middleware, and a global rate limiter. It registers the REST routers, exposes `/health` and `/health/db`, attaches the WebSocket server to the same HTTP server, centralizes Prisma errors, and handles SIGTERM/SIGINT shutdown.

### Authentication and authorization

- Clerk middleware parses the incoming identity context.
- `requireAuth` rejects requests without a Clerk user ID with `401`.
- User synchronization uses Clerk data to upsert an application `User` keyed by unique `clerkId`.
- `requireRole` loads the application user and enforces the requested role.
- Controllers perform resource-level checks, for example, only the job owner can edit/delete a job and only conversation participants can read or send messages.
- A user's role cannot be switched after it has been selected.

### Jobs

The job controller validates input with Zod, converts date strings to `Date`, converts Prisma Decimal values to JSON numbers, and supports pagination and filters. It indexes and filters by status, category, and location. If a valid user city is supplied, the current implementation loads matching jobs and sorts them using the static city proximity data in `src/data/cities.ts` before slicing the requested page.

### Engagements

Acceptance is intentionally in `src/services/engagement.service.ts`, rather than being a series of controller queries. The transaction checks existing active work and rejected jobs, performs a conditional capacity update, creates the engagement, and returns a consistent result.

Completion and cancellation are handled by `cancel.service.ts`. It checks that the engagement is active and that the caller is one of the two parties. Cancellation decrements capacity without going below zero and reopens a previously filled job.

### Reviews

Reviews can only be created for completed engagements by the worker or hirer involved. The subject is derived from the caller, so the client cannot choose an arbitrary review target. A composite unique constraint prevents the same author from reviewing the same subject twice for one engagement.

### Messaging

Conversation creation is idempotent by the unique `(jobId, workerId)` key. Messages are limited to 2,000 characters, persisted to PostgreSQL, then broadcast to both participants if connected. WebSocket authentication has a five-second deadline, verifies the Clerk token, limits the payload to 16 KiB, and includes a heartbeat/ping mechanism.

### Error handling and testing

The API returns structured validation errors and maps common Prisma errors such as unique constraint conflicts and missing records to `409` and `404`. The repository includes Vitest tests for a budget invariant and an integration-test placeholder that activates when `TEST_DATABASE_URL` is configured. The project also has TypeScript build, ESLint, and Docker build commands.

## 8. Scaling strategy

### Near-term scaling

- Run multiple stateless API containers behind a load balancer.
- Keep authentication stateless through Clerk tokens.
- Use a managed PostgreSQL instance with connection pooling and monitor connection limits.
- Add composite indexes based on actual query plans, especially for `(status, createdAt)`, `(workerId, status)`, and message pagination.
- Enforce bounded page sizes, cursor pagination, and selected fields for large lists.
- Add Redis for caching hot job-feed queries, rate-limit counters, and short-lived presence data.

### WebSocket scaling

The current `userSockets` map is process-local, so it works on one instance only. With multiple API instances, use a Redis Pub/Sub adapter or a dedicated realtime gateway. A message would be written to PostgreSQL, published to a channel, and delivered by whichever gateway owns the participant's connection. Sticky sessions can help operationally, but Pub/Sub is the durable horizontal-scaling mechanism.

### Database scaling

- Use connection pooling and separate read replicas for read-heavy feeds and review pages.
- Keep writes for acceptance/cancellation on the primary database because they depend on transactional consistency.
- Archive old messages or partition the message table when it becomes very large.
- Use `EXPLAIN ANALYZE`, slow-query logs, and metrics before adding indexes blindly.
- Consider PostGIS or a geospatial search engine when city-level proximity is no longer enough.

### Asynchronous work

Move non-critical work to a queue: push/email notifications, moderation, analytics, review aggregation, and search indexing. The synchronous transaction should contain only the data required to accept or cancel an engagement.

## 9. Security design and hardening

### Already implemented

- Clerk token-based authentication for HTTP and WebSocket paths.
- Role-based authorization plus resource ownership checks.
- Database foreign keys and unique constraints.
- Zod validation, strict update schemas, bounded JSON bodies, and bounded message length.
- Helmet security headers, configurable CORS, and rate limiting.
- No direct exposure of Clerk secrets in application responses.
- Conversation access restricted to its hirer and worker.
- Database errors normalized for clients while unexpected errors are logged server-side.

### Recommended production hardening

- Store secrets in a secret manager and rotate Clerk/database credentials.
- Configure an explicit allowlist for `CORS_ORIGINS`; do not rely on a permissive default in production.
- Use TLS everywhere and terminate TLS at a trusted load balancer.
- Add WebSocket per-user/message rate limits and validate every supported message type explicitly.
- Add content moderation and abuse reporting for chat and profile fields.
- Avoid returning `documents` or other sensitive profile fields unless the requesting user is authorized to see them.
- Add audit logs for role changes, job updates, cancellations, and moderation actions.
- Add CSRF protection if browser cookies are used for any authenticated flow.
- Add dependency, container, secret, and migration scanning in CI.
- Set `TRUST_PROXY` only for the known proxy topology so IP-based rate limiting cannot be spoofed.
- Add timeouts, request IDs, structured logs, and alerting for authentication failures and authorization anomalies.

## 10. Performance improvements

### Current choices

- Database indexes cover common foreign-key and filter columns.
- Pagination caps normal job-list requests at 100 records.
- Controllers select only required related user fields in many responses.
- The acceptance path uses one transaction and one conditional database update for capacity.
- WebSockets avoid polling for new messages.

### Improvements to implement next

1. Replace offset pagination with cursor pagination for jobs, conversations, messages, and reviews. Offset pagination gets slower and less stable as tables grow.
2. Add `createdAt, id` composite ordering for deterministic cursors.
3. Paginate messages instead of returning every message after a timestamp.
4. Fix proximity feed scalability by filtering candidates in SQL or using a geospatial index, rather than loading every matching job into application memory.
5. Add Redis caching with short TTLs for public job feeds and invalidate affected keys on job changes.
6. Add aggregate fields or a read model for average rating and review count if profile pages become hot.
7. Use compression at the edge, keep response payloads narrow, and avoid large nested Prisma includes.
8. Measure p50/p95/p99 latency, database time, error rates, WebSocket connection count, and event-loop lag.

## 11. Reliability and consistency considerations

The most failure-sensitive operation is acceptance. A check-then-increment implementation would permit oversubscription under concurrent requests. This project avoids that by using a transaction, a conditional update guarded by capacity/status, and a partial unique index for active worker engagements.

For production, I would add an explicit concurrency integration test that starts multiple acceptance requests against the same job and verifies:

- `filledCount` never exceeds `positions`.
- The number of active engagements equals the final filled count.
- A worker has no more than one active engagement.
- Failed requests return a clear `409` rather than creating partial state.

I would also add graceful database disconnect handling, readiness checks that include all critical dependencies, retry policies for transient database/network failures, and an outbox pattern if message notifications or other events must never be lost.

## 12. API surface to discuss in an interview

| Area | Endpoints | Purpose |
|---|---|---|
| Auth | `POST /auth/sync`, `GET /auth/me` | Sync Clerk identity and fetch profile |
| Jobs | `GET /jobs`, `GET /jobs/:id` | Public discovery and details |
| Hirer jobs | `POST/PATCH/DELETE /jobs`, `GET /hirers/me/jobs` | Job lifecycle and hirer dashboard |
| Worker actions | `POST /jobs/:jobId/accept`, `POST /jobs/:jobId/reject`, `GET /workers/me/jobs` | Worker choice and engagements |
| Engagements | `PATCH /engagements/:id` | Complete or cancel |
| Reviews | `POST /engagements/:id/review`, `GET /users/:id/reviews` | Trust and reputation |
| Profiles | `PATCH /users/me` | Onboarding and profile updates |
| Conversations | `GET/POST /conversations`, `GET/POST /conversations/:id/messages` | Durable chat operations |
| Realtime | `WS /ws` | Authenticated message delivery |

## 13. Why make this project?

The project demonstrates a realistic backend problem rather than only basic CRUD. It combines identity, role-based access, marketplace state, concurrency, relational modeling, real-time communication, validation, and deployment. It also addresses a practical gap: connecting local demand for skilled work with workers who need transparent, location-aware opportunities.

From an engineering perspective, it is a strong project because it makes correctness visible. The system must protect capacity, prevent duplicate relationships, preserve conversation privacy, and keep the database as the source of truth. Those are the same categories of problems that appear in production systems such as booking, hiring, delivery, and reservation platforms.

## 14. Short interview answers

**Why a modular monolith?**  The product is still evolving, and the workflows share one database and several invariants. A modular monolith is simpler to deploy and debug than microservices while still giving clear boundaries between controllers, services, persistence, and realtime delivery.

**How do you prevent two workers from taking the last position?**  Acceptance runs inside a database transaction. A conditional SQL update only increments the job while it is open and has capacity; if it updates no row, the request fails. The engagement is created in that same transaction.

**How do you prevent a worker from holding two active jobs?**  The service checks for an active engagement, and PostgreSQL also has a partial unique index on `workerId` where status is `ACTIVE`. The database constraint is the final protection against races.

**Why both REST and WebSockets?**  REST is reliable for commands and history, while WebSockets provide low-latency delivery. Messages are saved first, so a reconnecting client can recover through REST and the socket is not the source of truth.

**What is the current scaling limitation?**  The WebSocket registry is in process memory, so multiple instances need Redis Pub/Sub or a dedicated realtime gateway. The proximity feed also currently sorts in application memory and should move to a scalable geospatial/query-based approach.

**What would you build next?**  I would add concurrency integration tests, cursor pagination, Redis-backed realtime fan-out, notifications through a queue/outbox, observability, stronger privacy controls around documents, and payment/dispute workflows if the marketplace is ready for them.

## 15. Useful commands

```bash
npm run dev       # Run the development server with watch mode
npm run build     # Compile TypeScript into dist/
npm run lint      # Run ESLint
npm test          # Run Vitest
npm start         # Start the compiled production server
```

Required environment values include `DATABASE_URL`, `CLERK_SECRET_KEY`, and `CLERK_PUBLISHABLE_KEY`. `PORT`, `CORS_ORIGINS`, and `TRUST_PROXY` are deployment configuration values.

