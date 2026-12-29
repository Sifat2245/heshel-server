# Heshel (হেঁশেল) API

Heshel is a bilingual recipe-sharing social network. This service owns the account, recipe, community, and messaging data used by the [Heshel web app](https://github.com/Sifat2245/heshel). It powers everything from browsing a public recipe link to reviewing group submissions, matching pantry ingredients, planning meals, and connecting an audio call.

The backend is a modular Node.js application. Express serves HTTP routes and mounts GraphQL Yoga and Better Auth. A long-running Node deployment also attaches Socket.IO to the same HTTP server. PostgreSQL holds durable state for all of these entry points.

## Quick start

Use Node.js 24.x or another version supported by [package.json](./package.json), npm, and a PostgreSQL database or Neon development branch. A dedicated development database keeps seed and migration experiments isolated.

```sh
cp .env.example .env
# Set DATABASE_URL and, when using a pooler, set DIRECT_URL to the direct connection
npm ci
npx prisma migrate deploy
npm run dev
```

The API listens on `http://localhost:5000` by default. To check that it started, run `curl http://localhost:5000/health`. In development, `http://localhost:5000/graphql` exposes GraphiQL. Configure the frontend to use the same API origin.

### Sample data

```sh
# Populate a fresh development database with demo accounts, friendships, and feed content
npm run seed

# Add feed content to a database that already has the 100 active seeded accounts
npm run seed:feed
```

The full seed can reset known seeded credentials and preferences. The feed-only seed is suited to an existing demo database because it uses the existing accounts and inserts deterministic sample records. It adds 100 recipe posts, 100 casual posts, 20 polls, and 10 cooking groups with owners, admins, moderators, and members. It uses remote [Pexels photos](https://www.pexels.com/license/) and can be rerun without creating duplicate content. [Account seed](./prisma/seed.ts), [Feed seed](./prisma/seed-feed.ts)

## Why this stack

| Choice | How it helps Heshel |
| --- | --- |
| **Node.js and TypeScript** | One language across the API and frontend makes it easier to reason about GraphQL payloads, form inputs, and realtime events. The persistent Node entry point can handle both HTTP and long-lived Socket.IO connections. |
| **Express 5 and a modular monolith** | Auth, posts, groups, the kitchen, and Messenger have separate module boundaries and share one deployment and database. Many operations span those boundaries, such as joining a group, writing a post, and notifying members. Keeping one service makes those policies and transaction boundaries easier to follow. |
| **GraphQL Yoga** | Feed cards, post details, group moderation, and the recipe library need different subsets of related data. GraphQL makes those selections explicit. Yoga runs in Express alongside REST endpoints for auth, uploads, and compatibility. [GraphQL Yoga](https://the-guild.dev/graphql/yoga-server/docs) |
| **PostgreSQL on Neon and Prisma 7** | Foreign keys and uniqueness constraints fit relationships such as votes, memberships, bookmarks, and messages. Prisma supplies typed access and a migration history. Targeted SQL in queries and migrations handles work such as inbox summaries and ingredient indexing where the database can do it efficiently. |
| **Better Auth, its passkey plugin, and Nodemailer** | The application builds on existing session, OTP, and WebAuthn flows while keeping Heshel-specific rules, such as demo-account restrictions and contact visibility, in the application. SMTP keeps email delivery configurable for verification and recovery. [Better Auth](https://www.better-auth.com/docs/introduction) |
| **Socket.IO and WebRTC** | Socket.IO lets the server address a user’s active devices and signal events quickly. The database remains the source for message history and delivery state. WebRTC carries call audio directly between browsers or through a TURN relay. [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/), [WebRTC TURN](https://webrtc.org/getting-started/turn-server) |
| **Cloudinary and optional GIPHY/KLIPY integrations** | Media delivery is handled by services designed for uploads, transformation, or animated-media discovery. This keeps feed and media concerns separate while Heshel controls which posts or conversation attachments a viewer can access. |

## Request flow and interfaces

```mermaid
flowchart LR
  Web[Heshel web app] -->|HTTP| Express[Express]
  Express --> Auth[Better Auth and REST auth]
  Express --> Yoga[GraphQL Yoga]
  Express --> Rest[REST routes and uploads]
  Yoga --> Modules[Domain services and access policies]
  Rest --> Modules
  Auth --> DB[(PostgreSQL)]
  Modules --> DB
  Web <-->|Events and call signaling| Socket[Socket.IO]
  Socket --> Modules
  Web <-->|WebRTC audio| Peer[Peer browser or TURN relay]
```

- `/graphql` handles the main application queries and mutations. The GraphQL context resolves the viewer. Resolvers and services enforce post, group, recipe, and messaging permissions. Depth limits and HTTP rate limits bound request cost.
- `/api/auth/*` hosts Better Auth. Application REST routes are mounted under `/api/v1` and `/api` for current callers, including auth wrappers, uploads, and existing application endpoints.
- `/socket.io` is the default realtime path on the persistent server. Connections use the application session, and handlers check whether an event is permitted for the sender and the peer.
- `GET /health` reports the process status and whether Socket.IO is attached. Use this to distinguish a realtime node from the HTTP-only deployment.

See the [Express entry point](./src/app.ts), [GraphQL schema](./src/graphql/schema.ts), [REST routes](./src/routes.ts), and [realtime entry point](./src/realtime/socket.ts).

## Features and design decisions

### Feed, posts, polls, and visibility

Casual posts, recipes, polls, and reposts share a `Post` identity. Recipes add structured ingredients and steps, and polls have related options and votes. That lets every post use the same routing, audience checks, comments, and reactions while each post type retains its own rules. Poll updates and votes validate the allowed options and voting mode so multiple requests cannot leave an invalid ballot.

The home feed builds a bounded candidate set and ranks it using signals such as friendship, group membership, recipe type, engagement, and age. A ranked cursor carries the remaining ordered IDs, and subsequent requests recheck visibility. Group, profile, and explicitly filtered views can use bounded database pages with their own ordering. This balances discovery on the home feed with predictable browsing in a specific group or profile. Profile post queries exclude group posts.

Post visibility combines the post audience, account blocks, group policy, and publication status. Public links reuse these rules for signed-out viewers, and share mutations validate both the source and destination. Applying the rules in the API makes them effective when someone uses a deep link or calls a different client surface. Trash uses a soft-delete timestamp and a 30-day retention period so authors can restore posts before the cleanup job removes expired entries. [Post resolvers](./src/modules/posts/graphql/post.resolvers.ts), [Post visibility](./src/modules/posts/post-visibility.ts), [Trash service](./src/modules/posts/post-trash.service.ts)

### Groups, ownership, and moderation

Group privacy, discovery, join approval, and post approval are distinct settings. This lets a visible private group accept applications without exposing its discussions, or a public group keep its post review queue. Membership stores rule acceptance against the current rule version. The join mutation can reject a stale acknowledgment if the group’s rules changed while the join dialog was open.

Group admins, moderators, and members are scoped to their group. Ownership is tracked separately so moderation powers do not imply the ability to transfer ownership or change every group setting. Admin and moderator invitations and ownership transfers require acceptance by the recipient. Staff queues cover membership requests, posts, and reports. Reports can notify staff and notify the reporter on resolution, and group bans are scoped to the community.

Edits that require a second review are saved as revisions of the existing post. The published content remains available while reviewers consider the change, and approving the revision preserves the post ID and engagement. Featured posts use metadata on the existing post for the same reason. Group challenges check the group’s staff-only or all-members policy and track participation and recipe submissions separately from the general discussion feed. [Group schema](./prisma/schema/group.prisma), [Group services](./src/modules/groups)

### Recipe library, pantry, and planner

Bookmarks reference existing posts and can belong to multiple private cookbooks. Recipe access is checked when reading or saving, so a cookbook does not become a second copy of a private recipe. Cooked reviews have their own records because a cook’s rating and experience have a different lifecycle from a general comment.

Pantry matching first narrows visible recipes using indexed ingredient keys and then evaluates actual matches using ingredient names and aliases. This reduces the candidate set while letting the result report what the user has and what is missing. Each user’s weekly plan stores one entry per date and meal slot. Shopping quantities are scaled by servings and merged when units are compatible. Ambiguous quantities retain the wording of the original recipe.

Drafts save account-owned content and media independently of the published post. Version checks help stale edits fail safely, and publishing uses the regular post policy so a group draft still follows that group’s approval rules. [Kitchen services](./src/modules/kitchen), [Draft service](./src/modules/posts/post-draft.service.ts)

### Messaging, presence, and audio calls

1. The client sends a GraphQL mutation with a request ID. The backend validates the conversation, any reply target, and the attachment. It writes the message in a transaction, with a unique key for sender, recipient, and request ID. A retry can return the existing message.
2. After the transaction commits, Socket.IO signals the sender’s and recipient’s devices. Chat history and the inbox remain queryable with pagination, so a reconnect or polling client can catch up from the database.
3. Delivery and read acknowledgments update persisted timestamps. Typing uses throttled, short-lived socket signals with a cached permission check. Typing and presence can be replaced or skipped when the connection is slow, which keeps them off the durable message write path.
4. Messages outside an established conversation go through message requests. The sender can add to the pending thread and the recipient can accept it. Conversation-only blocks and account blocks let a user choose how widely to stop contact.

Call setup also uses authorized Socket.IO events. PostgreSQL records the call participants, timestamps, and outcome. Audio streams flow through WebRTC, and a TURN relay supports networks that cannot connect directly. Ringing and signaling state, active sockets, and typing coordination currently live within one server process, so run one persistent instance for the current architecture. The service maintains call expiry and missed-call outcomes even when a participant stops responding. [Messenger service](./src/modules/messenger/direct-message.graphql.ts), [Message requests](./src/modules/messenger/message-request.graphql.ts), [Call signaling](./src/modules/messenger/audio-call.socket.ts)

### Accounts, settings, and notifications

Email verification, password reset, two-factor choices, passkeys, and session management share the account model. Session validation supports revocation across HTTP and realtime connections. The shared demo account can sign in normally, while sensitive changes are restricted so one visitor cannot lock the next visitor out. Email and phone visibility are separate account choices because a person may want to share one without sharing the other.

Notifications persist in an inbox so they survive a missed socket event or a closed tab. Live delivery updates open clients faster, and category preferences belong to the account so they apply across sessions. Language, theme, and notification sound also have browser-level behavior documented by the frontend. [Better Auth setup](./src/lib/auth.ts), [Shared demo policy](./src/lib/shared-demo-account.ts), [Notifications module](./src/modules/notifications)

## Environment

Use [.env.example](./.env.example) as a variable list and supply credentials for your own environment.

| Variables | What they control |
| --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Prisma’s runtime PostgreSQL adapter uses `DATABASE_URL`. Prisma CLI uses `DIRECT_URL` when set and otherwise falls back to `DATABASE_URL`. A pooled runtime URL and a direct migration URL can target the same database. |
| `NODE_ENV`, `PORT` | App mode and HTTP port. Start the compiled service with `NODE_ENV=production` on the persistent host. |
| `BETTER_AUTH_URL`, `CLIENT_URL`, `CORS_ORIGINS` | Public API origin, frontend origin, and allowed HTTP origins. `CLIENT_URL` also supplies the passkey relying-party hostname. |
| `BETTER_AUTH_SECRET`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Signing secrets for authentication. Supply distinct secrets for the deployed environment. |
| `SMTP_*` | Email delivery for verification and two-factor or recovery codes. |
| `CLOUDINARY_*` | Cloudinary configuration for the upload routes. |
| `GIPHY_API_KEY`, `KLIPY_API_KEY` | Optional GIF and sticker provider keys used by signed-in browsers. Use browser-appropriate provider keys. |
| `SOCKET_ENABLED`, `SOCKET_PATH`, `SOCKET_CORS_ORIGIN` | Realtime enablement, route, and allowed Socket.IO origin. The path must match the frontend. |
| `CALLS_ENABLED`, `CALL_TURN_URLS`, `CALL_TURN_SECRET`, `CALL_STUN_URLS` | Audio-call configuration for a persistent Socket.IO host. Production calls require TURN URLs and a shared secret. Set `CALLS_ENABLED=false` to turn calling off. STUN URLs are optional. |
| `CRON_SECRET` | Bearer token expected by the scheduled trash cleanup endpoint. |

Prisma 7 configuration lives in [prisma.config.ts](./prisma.config.ts). The connection used by the running application is set separately in the [PostgreSQL adapter](./src/lib/prisma.ts). Applying migrations creates the tables and columns that the generated client expects. Regenerating the client alone only changes the TypeScript and runtime client. [Prisma ORM 7 guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7)

## Deployment

For live Messenger and audio calls, deploy one long-running service using the [Dockerfile](./Dockerfile) or the following commands. Run migrations from a build or release environment that has Prisma CLI and direct database access.

```sh
npm ci
npm run build
npx prisma migrate status
npx prisma migrate deploy
npm run start:prod
```

- Set the public HTTPS origins and enable Socket.IO. Point the frontend at this same service so a message saved over HTTP can be delivered to the connections owned by that instance.
- Forward WebSocket upgrades through the proxy and keep its timeout above the configured Socket.IO ping interval plus timeout.
- Apply `27_audio_calls` and subsequent pending migrations through Prisma before enabling calls. Set comma-separated relay URLs and the TURN shared secret. The backend issues temporary relay credentials for the participants. Serve the app over HTTPS so browsers can access the microphone. Local calls between browsers on the same machine can use a direct connection.
- [api/index.ts](./api/index.ts) is an HTTP-only Vercel entry point. Messenger can poll against it for stored messages. Features that require live typing, presence, or call signaling need the persistent service.
- The Vercel configuration runs daily trash cleanup. If operating the persistent service alone, schedule `GET /api/cron/purge-trash` with an `Authorization: Bearer` header containing `CRON_SECRET`.

For existing databases, schema changes should go through checked-in Prisma migrations. A migration can be verified against a disposable database or branch before deployment.

## Repository map and validation

```text
src/app.ts                   Express app and middleware
src/server.ts                Persistent HTTP and Socket.IO server
src/graphql/                 Schema, resolvers assembly, and viewer context
src/modules/                 Feature-specific GraphQL, REST, and domain services
src/realtime/                Socket connections, presence, and event handling
prisma/schema/               Current database models and enums
prisma/migrations/           Versioned SQL migrations
prisma/seed*.ts              Demo account, friendship, and feed data
api/index.ts                 HTTP-only deployment entry point
tests/                       Node.js tests for backend domain logic
```

```sh
npx tsc --noEmit
node --test tests/*.test.mjs
npx prisma validate
```

The [backend implementation handbook](./docs/backend/README.md) preserves the project’s earlier design and roadmap. Its dated source inventory and proposed contracts are useful for historical context. Use the current GraphQL schema, Prisma models, and migration history to verify what this build serves.
