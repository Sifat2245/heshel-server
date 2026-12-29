# Heshel Backend

Backend source for the recipe-sharing social platform, using **TypeScript, Express, PostgreSQL, Prisma, Better Auth and GraphQL Yoga**.

## Backend design documentation

Start with the [backend implementation handbook](docs/backend/README.md). It contains the current-source audit, proposed schema/relationships, scoped RBAC and privacy, end-to-end API workflows, a sequential roadmap after authentication, scaling/operations, migration/testing, and SQL integrity examples.

The current Prisma source defines 11 models. The proposed complete roadmap describes 79 logical tables (74 core + 5 optional), introduced by feature phase. This is a design specification; these tables and new contracts have not been deployed by writing the documentation.

- [What to build after authentication](docs/backend/06-implementation-roadmap.md)
- [All proposed tables and relationships](docs/backend/03-database-schema.md)
- [RBAC, group ownership and audiences](docs/backend/04-rbac-and-privacy.md)
- [Current source gaps and API mismatches](docs/backend/01-current-state.md)

## Current source layout

- `src/modules/`: authentication, users, posts, groups, media, admin and health modules.
- `src/graphql/`: GraphQL Yoga schema and actor context.
- `src/lib/auth.ts`: Better Auth configuration.
- `prisma/schema/`: PostgreSQL models and enums.
- `prisma/seed.ts`: current seed entry point.

The existing source mounts provider authentication under `/api/auth/*`, application REST routes under `/api` and `/api/v1`, and GraphQL through Yoga. Existing legacy recipe routes and the canonical planned contracts differ; consult the source audit rather than assuming every documented target endpoint already exists.

## Development

Use a Node.js version supported by `package.json`, install from the lockfile, and use an isolated development database. Keep environment files and credentials out of version control. Prisma 7 uses `DATABASE_URL` at runtime through the PostgreSQL adapter. Its CLI uses `DIRECT_URL` for migrations when provided.

```sh
npm ci
npm run dev
```

Use `npm run build` for TypeScript compilation. Review existing migration history before changing a populated database. Production schema changes require reviewed versioned migrations and a restore plan; do not use development `db push` as a production migration process.

## Production Messenger

Deploy this backend to one long-running Node service using the included Dockerfile or the commands below. The service handles REST, GraphQL and `/socket.io` on the same port. Keep these on the same backend instance because Socket.IO rooms, typing and active status currently live in process memory. The Vercel function in `api/index.ts` serves HTTP and the client uses GraphQL polling when connected to that deployment.

| Setting | Value |
| --- | --- |
| Install and build | `npm ci && npm run build` |
| Start | `npm run start:prod` |
| Health check | `GET /health` returns `"realtime": true` when Socket.IO is attached |
| Environment | Set `NODE_ENV=production`, `SOCKET_ENABLED=true` and the existing database, authentication and service variables from `.env.example` |
| Domains | Set `BETTER_AUTH_URL` to the public HTTPS backend origin and `CLIENT_URL` to the public HTTPS frontend origin. Prefer domains on the same site, such as `api.example.com` and `app.example.com`, for browser session cookies. |
| Proxy | Forward WebSocket upgrades and keep the connection open beyond the configured Socket.IO ping interval plus timeout |
| Frontend build | Set `VITE_API_URL` to that HTTPS backend origin. Remove stale `VITE_SOCKET_URL` and `VITE_SOCKET_ENABLED=false` overrides before rebuilding. |

Use the same PostgreSQL database as the existing backend and verify its migration status before switching traffic. Keep the existing Vercel trash cleanup schedule if that deployment stays online. When retiring it, schedule `GET /api/cron/purge-trash` on the new host daily with the existing `CRON_SECRET` as a bearer token.

### Audio calls

Apply `27_audio_calls` with `npx prisma migrate deploy` before switching traffic to this build. Enable audio calls on the persistent Socket.IO service and run the frontend over HTTPS for microphone access.

Configure a TURN relay with shared-secret authentication, such as coturn. Set `CALL_TURN_URLS` to its comma-separated WebRTC relay URLs and `CALL_TURN_SECRET` to the relay’s shared secret. The backend issues temporary TURN credentials to the two call participants. `CALL_STUN_URLS` is optional. Production audio calling stays disabled until the TURN settings are present. `CALLS_ENABLED=false` also disables new calls. Local development can use direct connections on the same machine without a TURN service.

Incoming calls ring while Heshel is open. The server stores call timestamps and outcomes in PostgreSQL, and Socket.IO exchanges call control and connection information. WebRTC carries the audio between browsers or through the TURN relay.

## Documentation validation

```sh
python3 docs/backend/validate_docs.py
```

This validates documentation consistency only. Backend integration, authorization, migration and load-test acceptance plans are documented separately and must be implemented alongside their feature phases.
