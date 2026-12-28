# ADR 0001: Foundation stack

Date: 2026-12-25. Status: accepted.

## Decisions

| Area | Choice | Why | Revisit when |
|---|---|---|---|
| Language and API | TypeScript, Fastify 5, Zod 4 | One schema validates requests, enforces responses and generates OpenAPI | |
| Database | PostgreSQL 18 through `embedded-postgres` | Real server without Docker or root. The npm wrapper is a beta release and is for local use only | A hosting target is approved |
| Portal | React 19 and Vite, no Refine | When this was decided, the two working screens were a decision flow and a timeline, not record administration. This was judged from the design; no Refine spike was run | Governance needs many admin forms |
| Identity | Local accounts, scrypt passwords, server-side sessions | Smallest honest boundary. Role and organization are looked up on every request | OIDC work in the Governance module. Replace `principal()` in `apps/api/server.ts` |
| Policy | One typed `decide()` function over versioned rules, default deny | Enough to prove enforcement in the API and worker | The Governance module compares it with OPA. Keep one engine |
| Jobs | PostgreSQL outbox with leases | The run and its job commit together; no extra service | Measured throughput requires it |
| Layout | One npm package with this folder structure | One lockfile and no internal publishing | A module needs separate deployment |

## Tenant isolation

Four layers: the organization comes only from the session; every tenant query runs inside `withTenant`; composite foreign keys prevent cross-organization links; row-level security applies to database roles that own nothing. Five narrow database functions work without an organization: sign-in lookup, session lookup, session start, session end and job claim.

## Delivery

Jobs run at least once and at most five times. A unique key limits each kind of receipt to one per run. This covers effects inside this database only; it is not a guarantee for external systems.

## Modules

A module exports routes and tasks through `packages/module-kit`; one registry file lists them. The API and worker stay unchanged when a module is added, and startup fails if a module uses another's names. A run carries its task name and input, so there is one queue for all modules.

## Licenses

All dependencies are permissive (MIT, ISC, BSD, Apache-2.0, BlueOak) except `lightningcss`, a build-time tool under MPL-2.0. `npm audit` reported no known vulnerabilities on 2026-12-25.
