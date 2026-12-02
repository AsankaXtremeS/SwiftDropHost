# Member 9 Webhook Fix Validation Report

**Date:** 2026-12-02
**Recommendation:** **NOT READY FOR RELEASE**
**Scope:** Merchant delivery log loading, automatic merchant-page updates, and test-event logging clarity.

## Executive summary

The delivery-log source has a confirmed pagination-contract mismatch: the backend controller returns a Spring `Page<WebhookDeliveryResponse>`, while the frontend models the result as the nested `PagedModel` shape (`content` plus `page`). The page reads `result.page.totalPages` in its success callback. If the returned page metadata is top-level, this throws after the request succeeds; the sibling rejection handler does not catch exceptions thrown by the success callback, leaving the component at “Loading delivery log...”.

The fix normalizes either supported pagination representation in the merchant webhook API client, validates the response, and uses the existing `useApiData` loader for the delivery log. Its optional refresh timer schedules the next request only after the current request settles, keeps the current page/filter key, and cleans up on unmount. The dashboard counts, recent orders, last successful webhook and orders list use the same authenticated REST APIs with five-second polling. Order details keep their existing tracking-status stream; no new real-time service or external-webhook dependency was introduced.

Test events are intentionally not saved as parcel delivery rows. `sendTest()` sends a signed sample and returns an immediate result; `webhook_deliveries.parcel_id` is non-null and references a real parcel. The UI now states that distinction, and the integration test asserts that sending tests does not create parcel delivery rows.

The final frontend validation passed: 102 suites and 678 tests, plus the production build, lint and formatting checks. An earlier run made concurrently with other frontend commands had one failure in an untouched admin-user pagination test; its isolated rerun and the following serial full-suite rerun passed, so it was not reproducible. Fresh backend compilation and all 973 Surefire unit tests passed in an isolated Java 25 Maven container (457 production and 161 test sources compiled). Failsafe/Testcontainers integration tests were not run because the Maven container was not given Docker-daemon access. An isolated local backend and frontend were started using separate test services; authenticated merchant sign-in, delivery-list response shape/filtering, UI empty state and polling were exercised. The hosted GETs without an approved merchant session returned HTTP 401, so no production response body or merchant data was inspected.

## Before and after

| Issue | Before | After |
|---|---|---|
| Delivery log loading | Frontend assumes nested `page` metadata; reading `result.page.totalPages` can throw in the success callback and leave loading active. | API client normalizes direct Spring `Page` and nested `PagedModel` shapes, rejects malformed data with a visible API error, and the component uses one managed data-loading path. |
| Dashboard staleness | Counts, recent orders and integration status load once. | Existing authenticated endpoints refresh every five seconds; the profile and user-entered webhook settings are not polled or overwritten. |
| Orders list staleness | Existing filters and pagination load once. | The currently selected page and filters refresh every five seconds without resetting the URL state. Order details retain the existing status stream. |
| Delivery log staleness | Log loads on mount or explicit operations only. | The current filtered page refreshes every five seconds; loading does not flicker during a successful background refresh. |
| Test event wording | Empty-state copy suggested a test event would appear as a persisted delivery. | Copy distinguishes persisted parcel-status attempts from the immediate test-event result. No fake parcel or database change was added. |

## Root-cause analysis

### A. Delivery log stuck loading

- **Evidence:** `MerchantWebhookController.deliveries` returns `Page<WebhookDeliveryResponse>` ([MerchantWebhookController.java](../backend/src/main/java/com/swiftdrop/merchant/controller/MerchantWebhookController.java#L70)). The shared frontend `Paged<T>` type represents nested `page` metadata ([parcel.ts](../frontend/src/types/parcel.ts)). The previous table success callback accessed `result.page.totalPages` before calling `setLoading(false)`.
- **Confirmed source defect:** the backend and frontend page contracts were not normalized at the API boundary. `MerchantDashboardPage` used only `.content`, so it could display the latest successful delivery while not exercising the broken pagination access.
- **Hosted evidence:** both `GET /api/v1/merchant/webhook/deliveries?page=0&size=10` and `GET /api/v1/merchant/webhook/deliveries?page=0&size=10&status=DELIVERED` returned **401 application/json** without authentication. The hosted JSON shape, content and ownership filtering could not be inspected without an approved merchant session.
- **Fix:** [api.ts](../frontend/src/features/merchant-webhooks/api.ts) accepts direct or nested pagination, validates content and metadata, and throws a user-safe `ApiRequestError` for unexpected structures. [DeliveryLogTable.tsx](../frontend/src/features/merchant-webhooks/components/DeliveryLogTable.tsx) now uses the shared loader for success, error/retry, pagination, status changes, stale-key handling and unmount cleanup.
- **Safety:** the API path, authentication, merchant scoping, status filter, page size and backend response contract are unchanged. No delivery payload or secret is exposed.
- **Regression evidence:** frontend tests cover direct and nested page metadata, malformed content and pagination, empty/error states, filters, pagination, retry and polling. [WebhookIT.java](../backend/src/test/java/com/swiftdrop/merchant/WebhookIT.java#L243) contains assertions for the HTTP page shape and filtered response; the Failsafe integration test was not run. The same direct Spring `Page` shape and status filter were independently checked against the isolated live backend.

### B. Merchant UI requires manual refresh

- **Root cause:** dashboard counts, recent orders and integration status use one-shot `useApiData` calls. The orders list also loads once. A merchant-wide SSE/WebSocket subscription is not present; the existing order-detail stream is scoped to an individual public tracking number ([useLiveOrder.ts](../frontend/src/features/merchant-portal/useLiveOrder.ts)).
- **Fix:** opt those dashboard and orders-list calls into five-second polling through `useApiData`. Calls use the same authenticated merchant APIs, independently of whether external webhook delivery succeeds or is enabled. The existing per-order status stream is unchanged.
- **Safety:** filters and URL pagination remain the request key; the refresh timer is cleared on unmount, stale keyed requests cannot update the new view, and background loads do not show the initial loading state while the prior result remains available.
- **Validation:** component tests verify changed dashboard counts, total count, recent orders and last successful delivery, and verify that the orders list keeps its selected filter during refresh. Test execution results are below.

### C. Delivery log does not update automatically

- **Root cause:** there was no periodic refetch of persisted delivery records.
- **Fix:** the delivery log polls its currently selected page and status every five seconds via the shared loader. Requests are sequential during polling (the next timeout is scheduled after settlement); key changes and unmounting invalidate old results.
- **Architecture:** this is **automatic REST polling**, not WebSocket/SSE. Browser polling is separate from signed outbound webhooks to merchant servers. The dashboard/log continue to use SwiftDrop APIs if the external receiver is down or webhook delivery is disabled.

### D. Test event persistence

- **Evidence:** `WebhookDeliveryService.sendTest()` sends a sample via the sender and returns a `WebhookTestResponse`; it does not save a `WebhookDelivery` ([WebhookDeliveryService.java](../backend/src/main/java/com/swiftdrop/merchant/service/WebhookDeliveryService.java#L50)). The table requires `parcel_id` and enforces a foreign key to `parcels` ([V1__init.sql](../backend/src/main/resources/db/migration/V1__init.sql#L349)).
- **Design decision:** test sends are intentionally not part of the persisted parcel-delivery log. Persisting them there would require a real parcel or a schema/API redesign.
- **Fix:** the delivery-log description and empty state say that test results are temporary feedback and are not persisted. A `WebhookIT` assertion covers this behavior but remains unexecuted because the Testcontainers suite was not run.

## Changed files

| File | Reason and change | Scope / impact |
|---|---|---|
| [CourierService.java](../backend/src/main/java/com/swiftdrop/dispatch/service/CourierService.java) | Remove an unused `Pageable` import. | Unrelated courier cleanup; no runtime behavior; exclude from Member 9 commit. |
| [api.ts](../frontend/src/features/merchant-webhooks/api.ts) | Normalize direct/nested pagination and validate delivery records and pagination metadata. | Member 9 webhook API; no endpoint or wire-contract change. |
| [DeliveryLogTable.tsx](../frontend/src/features/merchant-webhooks/components/DeliveryLogTable.tsx) | Replace duplicate request logic with `useApiData`, add five-second polling, preserve filtering/pagination, clarify test-event behavior. | Member 9 webhook UI. |
| [MerchantWebhookController.java](../backend/src/main/java/com/swiftdrop/merchant/controller/MerchantWebhookController.java) | Remove an unused `Pageable` import. | Member 9 controller file; no runtime behavior or API change. |
| [WebhookIT.java](../backend/src/test/java/com/swiftdrop/merchant/WebhookIT.java) | Assert direct Spring `Page` metadata and filtered responses; assert test events do not persist parcel delivery rows; remove an unused import. | Member 9 webhook integration tests only; backend runtime unchanged. |
| [OrderApiServiceTest.java](../backend/src/test/java/com/swiftdrop/merchant/service/OrderApiServiceTest.java) | Chain Mockito stubbing to avoid generic varargs-array warning. | Member 9 order API test only; assertion behavior unchanged. |
| [useApiData.ts](../frontend/src/features/shared-parcels/useApiData.ts) | Add optional sequential polling with timer cleanup; default behavior for existing callers is unchanged. | Shared frontend helper; limited behavior change only for callers opting in. |
| [useApiData.test.ts](../frontend/src/features/shared-parcels/useApiData.test.ts) | Verify no polling by default, sequential polling, recovery after a temporary failure, retained data and timer cleanup. | Shared helper regression tests; confirms opt-in behavior and default compatibility. |
| [MerchantDashboardPage.tsx](../frontend/src/features/merchant-portal/pages/MerchantDashboardPage.tsx) | Poll counts, recent orders and integration status every five seconds. | Cross-slice merchant portal consumer; impact limited to automatic refresh. |
| [OrdersPage.tsx](../frontend/src/features/merchant-portal/pages/OrdersPage.tsx) | Poll the selected order-list page every five seconds. | Cross-slice merchant portal consumer; filter/page URL behavior unchanged. |
| [api.test.ts](../frontend/src/features/merchant-webhooks/api.test.ts) | Test direct/nested response normalization and malformed response errors. | Member 9 regression tests. |
| [DeliveryLogTable.test.tsx](../frontend/src/features/merchant-webhooks/components/DeliveryLogTable.test.tsx) | Test rows, pagination, filter, retry, error/empty states, test feedback and polling. | Member 9 regression tests. |
| [useApiData.test.ts](../frontend/src/features/shared-parcels/useApiData.test.ts) | Verify sequential polling, retained data while a request is pending, and timer cleanup. | Shared helper regression test. |
| [MerchantDashboardPage.test.tsx](../frontend/src/features/merchant-portal/pages/MerchantDashboardPage.test.tsx) | Verify counts/recent orders/last successful webhook refresh. | Merchant portal regression test. |
| [OrdersPage.test.tsx](../frontend/src/features/merchant-portal/pages/OrdersPage.test.tsx) | Verify automatic refresh leaves the selected filter intact. | Merchant portal regression test. |
| [ParcelServiceTest.java](../backend/src/test/java/com/swiftdrop/parcel/service/ParcelServiceTest.java) | Use an explicitly typed Mockito `Specification<Parcel>` matcher. | Unrelated parcel-test warning cleanup; no behavior change; exclude from Member 9 commit. |
| [MEMBER_9_WEBHOOK_FIX_VALIDATION_REPORT.md](MEMBER_9_WEBHOOK_FIX_VALIDATION_REPORT.md) | This validation report. | Requested documentation deliverable. |

The task also requires changes in the dashboard and orders consumers. `docs/merchant-portal.md` describes the merchant portal as a separate slice; the repository ownership registry currently lists cross-cutting frontend ownership as TBD. Changes to those consumer pages and the shared loader are limited to opt-in refresh. No production backend logic, schema, shared authentication, parcel business rules, API keys, signatures or retry architecture were changed.

`docs/API_CONVENTIONS.md` was already modified before this task began. It was not edited or included in the requested work.

## Baseline, complete diff and commit scope

- **Project directory:** `SwiftDropHost` (the repository containing the backend and frontend manifests).
- **Git baseline:** `HEAD` and `origin/main` are both `41c184b`; the checked-out branch is `main`, not one of the listed Member 9 feature branches.
- **Initial working-tree inventory against that baseline:** 13 modified tracked files and 4 new untracked files; no deleted files. After adding this report and the full-project validation report, the final inventory is 13 modified tracked files and 5 new untracked deliverables/tests. The temporary validation override and generated environment file were removed after runtime checks. `git diff --check` passed for the tracked diff; frontend formatting checks passed for the frontend files.
- **Member 9 changes:** webhook API normalization and delivery-log behavior; merchant dashboard/orders polling; the opt-in shared polling helper and focused tests; the related backend integration assertions; and the validation report. The dashboard/orders page edits are cross-slice frontend consumers required for merchant status visibility. The shared hook's no-option behavior is covered by a regression test.
- **Non-Member 9 edits to exclude from the Member 9 commit:** `backend/src/main/java/com/swiftdrop/dispatch/service/CourierService.java` (unused import only) and `backend/src/test/java/com/swiftdrop/parcel/service/ParcelServiceTest.java` (typed matcher warning cleanup only). Neither changes business logic. Keep them for a separate cleanup change if desired.
- **Pre-existing unrelated edit to exclude:** `docs/API_CONVENTIONS.md` contains a blank-line-only worktree change that predates this validation.
- **Behavior impact:** the intended frontend change is automatic five-second refresh on the merchant dashboard, orders list and delivery log. API routes/contracts, authentication, database schema, delivery status transitions and retry policy are unchanged. No other-member production business logic was altered.
- **Commit boundary:** do not commit this working tree directly while it is on `main`. Move or apply only the Member 9 changes to the intended feature branch, exclude the two unrelated warning cleanups and the pre-existing API conventions edit, then review the staged diff. No branch switch, commit, push or merge was performed.

## Member 9 contribution validation matrix

| Responsibility | Existing implementation / tests | Result in this run |
|---|---|---|
| Merchant order creation, retrieval, status, merchant association and pricing | `OrderApiController`, `OrderApiService`; existing `MerchantOrderApiIT`, `OrderApiControllerWebMvcTest`, `OrderApiControllerTest` | Backend compilation/unit suite **PASS**; `*IT` workflow **NOT RUN**. No order API implementation changed. |
| API key / OAuth acceptance, revocation, validation and merchant isolation | Existing `ApiKeyIT`, `ApiKeyAuthenticationFilterTest`, `OAuthTokenControllerTest`, `MerchantApiKeyServiceTest` | Backend compilation/unit suite **PASS**; Testcontainers/merchant-isolation integration cases **NOT RUN**. No authentication behavior changed. |
| Webhook settings, HTTPS endpoint restrictions, subscriptions and secret rotation | Existing `WebhookSettingsServiceTest` and `WebhookIT`; `WebhookSettingsService` and `WebhookSecretService` | Backend compilation/unit suite **PASS**; HTTPS/settings integration workflow **NOT RUN**. No settings or secret code changed. |
| Signed status webhook delivery, persistence, failed responses and retries | `WebhookDeliverySender`, `WebhookDispatcher`, `WebhookRetryJob`; existing HTTPS-receiver `WebhookIT` and `WebhookDispatcherTest` | Unit suite **PASS**; actual HTTPS receiver, HTTP status/retry matrix and end-to-end signature verification **NOT RUN**. Sender/dispatcher/retry code is unchanged. |
| Delivery log HTTP response, filtering and pagination | `MerchantWebhookController.deliveries`; added assertions in `WebhookIT`; frontend API normalization tests | Frontend normalization tests **PASS**; isolated authenticated backend list and filter **PASS** (direct Spring `Page`, HTTP 200); hosted payload remains **BLOCKED** by HTTP 401 without a hosted merchant token. `WebhookIT` **NOT RUN**. |
| Delivery log UI, retries, status filters and empty/error/loading states | `DeliveryLogTable`; `api.test.ts`, `DeliveryLogTable.test.tsx` | **PASS** — included in the frontend suite. |
| Automatic merchant dashboard and order-list updates | Dashboard/orders merchant endpoints; `MerchantDashboardPage.test.tsx`, `OrdersPage.test.tsx`; existing `useLiveOrder` for order details | Component tests **PASS**; local authenticated browser confirmed dashboard/orders data and repeated selected-page REST requests. No parcel status was changed during the browser run. |
| Test event behavior | `WebhookDeliveryService.sendTest`, `webhook_deliveries` FK; added `WebhookIT` assertion and UI copy | Frontend copy/unit coverage **PASS**; backend persistence assertion **NOT RUN**. No test event was sent because a trusted local HTTPS receiver was not configured; no parcel delivery row was created. |
| API documentation accuracy and hosted browser workflow | Swagger annotations, `docs/merchant-portal.md`, hosted deployment | Isolated local authenticated merchant UI **PARTIALLY VERIFIED**; hosted browser and deployed documentation **NOT RUN**. No API documentation contract was changed. |

## Test results

### Executed and passed

| Test ID | Feature / procedure | Expected | Actual | Result |
|---|---|---|---|---|
| FE-01 | `npm test -- --runInBand` | All frontend tests pass. | Final serial run: 102 suites, 678 tests passed, 0 failed. One earlier concurrent run had one non-reproducible failure in an untouched admin-user test; the isolated suite passed 14/14 and the subsequent full run passed. | **PASS** |
| FE-02 | Targeted tests: `useApiData.test.ts`, webhook `api.test.ts`, `DeliveryLogTable.test.tsx`, dashboard and orders page tests. | New pagination, load/error, retry, polling, recovery and default no-polling regressions pass. | 5 suites, 34 tests passed, 0 failed. | **PASS** |
| FE-03 | `npm run build` | TypeScript project build and Vite production build succeed. | `tsc -b` succeeded; Vite transformed 2,441 modules and built successfully. | **PASS** |
| FE-04 | `npm run lint` | ESLint reports no errors. | Completed successfully. | **PASS** |
| FE-05 | `npm run format:check` | All frontend files conform to Prettier. | All matched files passed. | **PASS** |
| BE-01 | Fresh Java 25 compile plus `mvn clean test`. | Recompile all production/test sources and run backend unit tests. | 457 production and 161 test sources compiled; 973 tests passed, with 0 failures/errors/skips. | **PASS** |
| RT-01 | Local authenticated merchant browser and API smoke tests. | Verify actual sign-in, merchant data, direct page shape, filtering and polling. | Sign-in and pages loaded; authenticated list/filter were HTTP 200; unauthed list was HTTP 401; page and polling evidence appears below. | **PASS (partial E2E)** |
| FE-06 | Unauthenticated hosted GET, unfiltered delivery list. | Establish access/status without reading protected data. | HTTP 401, `application/json`. No body/record data inspected. | **BLOCKED** for hosted payload verification |
| FE-07 | Unauthenticated hosted GET, `status=DELIVERED`. | Establish access/status without reading protected data. | HTTP 401, `application/json`. No body/record data inspected. | **BLOCKED** for hosted payload verification |
| FE-08 | `git diff --check`. | No whitespace errors in the patch. | Completed successfully against the tracked working-tree diff. | **PASS** |

### Blocked or not run

| Test ID | Command / procedure | Expected | Actual | Result |
|---|---|---|---|---|
| BE-01 | Fresh backend compile in `maven:3.10-eclipse-temurin-25`. | Compile all production and test sources from a clean isolated workspace. | 457 production and 161 test sources compiled successfully with `--release 25`. | **PASS** |
| BE-02 | `mvn clean test` in the Java 25 container. | Run backend unit tests without relying on stale classes. | 973 tests passed; 0 failures, errors or skips. Maven emitted private-feed metadata 401 warnings, but all dependencies resolved and the build succeeded. | **PASS** |
| BE-03 | Failsafe `*IT.java` suite / `mvn verify`. | Run Testcontainers-backed integration tests, including `WebhookIT`. | **NOT RUN** — the isolated Maven container was not granted Docker-daemon socket access. No daemon socket was exposed. | **NOT RUN** |
| BE-04 | Full `docker compose up --build` application image build. | Build and start the frontend/backend images with isolated support services. | Image download failed when Docker could not resolve `production.cloudfront.docker.com`. This was an environment/network failure. The app was subsequently run using an isolated Java 25 Maven container and local Vite server. | **BLOCKED (image build only)** |
| BE-05 | Authenticated local merchant list and filter requests; unauthenticated control. | Confirm API authorization, direct page shape and status filter. | Synthetic merchant login succeeded; list and `status=DELIVERED` returned HTTP 200 with direct Spring `Page` metadata; unauthenticated list returned 401. Hosted GETs still return 401 without hosted auth. | **PASS locally / hosted payload BLOCKED** |
| E2E-01 | Isolated local browser sign-in, merchant dashboard, orders and delivery updates. | Confirm actual merchant UI loads, displays data and issues repeated filtered REST requests. | Merchant login and pages succeeded. Dashboard showed 3 seeded orders (2 active, 1 delivered); order list and delivery log showed real seeded/empty states. Repeated polling and the `DELIVERED` filter query were observed. | **PASS (partial workflow)** |
| E2E-02 | Actual HTTPS receiver, signed test event, status transition, delivery persistence/retry, and separate admin/courier sessions. | Verify full multi-role webhook lifecycle. | **NOT RUN** — no trusted local receiver was configured; no status mutation or test event was sent. Testcontainers integration cases also remain unexecuted. | **NOT RUN** |

### Isolated local runtime evidence

| Test ID | Procedure | Expected | Actual | Result |
|---|---|---|---|---|
| RT-01 | Start Postgres, RabbitMQ, Redis and Mailpit under project `swiftdrop-m9-validation-20261202`, with separate named volumes and alternate host ports. | Isolated support services are healthy and sibling project is untouched. | All four services reported healthy; only the named validation project was started. | **PASS** |
| RT-02 | Start the current backend source in a fresh Java 25 Maven container on the isolated network; check `/actuator/health/liveness`. | Backend connects to the isolated dependencies and remains up. | HTTP 200 liveness; startup completed and synthetic sample data loaded after the admin bootstrap existed. | **PASS** |
| RT-03 | Sign in as the seeded approved demo merchant in the local browser. | Merchant dashboard opens with authenticated account context. | Login returned HTTP 200; browser reached `/merchant`, showing the seeded business and 3 orders. | **PASS** |
| RT-04 | Request the delivery list and `status=DELIVERED` with the merchant token; repeat without a token. | Authenticated requests return the direct page shape; unauthenticated request is rejected. | Both authenticated requests returned HTTP 200; fields included `content`, `number`, `totalPages`, `totalElements` and Spring `Page` metadata. The unauthenticated request returned HTTP 401. The isolated list contained zero webhook deliveries. | **PASS** |
| RT-05 | Browse `/merchant/delivery-updates`; wait through multiple polling intervals and select Delivered. | Empty state is visible; the current status filter is sent while polling continues. | The page displayed “No webhook deliveries”; four unfiltered list requests were observed over 11 seconds, and selecting Delivered sent `status=DELIVERED`. | **PASS** |
| RT-06 | Browse the merchant orders page, select Delivered, and wait through a poll interval. | The selected filter remains in the URL/request after automatic refresh. | The URL remained `?status=DELIVERED`; repeated requests included `page=0&size=10&status=DELIVERED`, and the one matching seeded order remained visible. | **PASS** |
| RT-07 | Configure webhook settings and call the test-event sender against a trusted local receiver. | Verify outbound HTTPS request, HMAC, persistence semantics and response feedback. | **NOT RUN** — outbound webhook delivery requires an HTTPS receiver and a certificate trusted by the Java runtime. No external endpoint was contacted. The unconfigured endpoint was shown in the UI as “Not configured.” | **NOT RUN** |

### Requested test-case-by-test-case status

The backend production and test sources compile under Java 25, and all 973 Surefire unit tests passed. The A/B/C rows report requested integration or end-to-end behavior: associated `*Test.java` unit tests are included in BE-02, but do not replace the HTTP/database/browser workflow. Rows marked **NOT RUN (BE-03)** remain unverified because Failsafe/Testcontainers integration workflows were not executed; Docker-daemon access was deliberately not exposed to the Maven container.

#### A. Merchant Order API

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| A1 | Create order with a valid API key. | Order accepted. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A2 | Check create response. | HTTP 201 and tracking number. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A3 | Check parcel association. | Parcel belongs to the API key’s merchant. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A4 | Check merchant portal after creation. | Order is listed for that merchant. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A5 | Check fee. | Existing pricing module calculates the fee. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A6 | GET `/api/v1/orders/{trackingNumber}`. | Correct order details returned. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A7 | GET `/api/v1/orders/{trackingNumber}/status`. | Current order status returned. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A8 | Omit `X-API-Key`. | Request rejected. | **NOT RUN (BE-03)** — `ApiKeyAuthenticationFilterTest`, `ApiKeyIT`. |
| A9 | Supply invalid API key. | Request rejected without key disclosure. | **NOT RUN (BE-03)** — `ApiKeyAuthenticationFilterTest`, `ApiKeyIT`. |
| A10 | Use revoked API key. | Request rejected. | **NOT RUN (BE-03)** — `ApiKeyIT`. |
| A11 | Submit invalid order payload. | Validation error returned. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A12 | Submit negative/invalid weight. | Validation error returned. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A13 | Use suspended or unapproved merchant. | Request rejected. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`, `ApiKeyIT`. |
| A14 | Access another merchant’s order. | Cross-merchant access denied. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A15 | Repeat external order reference. | Idempotent result; no duplicate order. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| A16 | Use OAuth client credentials, where supported. | Token behavior matches the existing contract. | **NOT RUN (BE-03)** — `OAuthTokenControllerTest`, `ApiKeyIT`. |
| A17 | Compare API documentation with routes. | Documentation matches deployed API. | **NOT RUN** — no authenticated/deployed documentation check. |

#### B. Webhook settings

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| B1 | Save a valid HTTPS endpoint. | Settings persist. | **NOT RUN (BE-03)** — `WebhookSettingsServiceTest`, `WebhookIT`. |
| B2 | Submit invalid/prohibited endpoint. | Request rejected. | **NOT RUN (BE-03)** — `WebhookIT`. |
| B3 | Enable webhook delivery. | Active setting persists. | **NOT RUN (BE-03)** — `WebhookIT`. |
| B4 | Disable webhook delivery. | Inactive setting persists and stops automatic sends. | **NOT RUN (BE-03)** — `WebhookIT`. |
| B5 | Save/load event subscriptions. | Selected event types persist. | **NOT RUN (BE-03)** — `WebhookSettingsServiceTest`, `WebhookIT`. |
| B6 | Reload browser/settings. | Saved values are restored. | **NOT RUN (BE-03)** — no authenticated browser session. |
| B7 | Rotate signing secret. | New secret returned under existing one-time-display contract. | **NOT RUN (BE-03)** — `WebhookIT`. |
| B8 | Re-read settings after rotation. | Secret not exposed again. | **NOT RUN (BE-03)** — `WebhookIT`. |
| B9 | Read/update another merchant’s settings. | Merchant isolation maintained. | **NOT RUN (BE-03)** — backend tests not run. |

#### C. Webhook delivery

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| C1 | Send test webhook to controlled HTTPS receiver. | Receiver gets HTTP POST. | **NOT RUN (BE-03)** — existing `WebhookIT` covers the receiver; not run. |
| C2 | Inspect headers and body. | JSON and required signature/timestamp headers. | **NOT RUN (BE-03)** — `WebhookIT`; user supplied prior hosted evidence only. |
| C3 | Create merchant order. | Order is created through the existing API. | **NOT RUN (BE-03)** — `MerchantOrderApiIT`. |
| C4 | Change status through allowed workflow. | Automatic webhook is sent. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C5 | Inspect status event. | Correct previous/new status. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C6 | Inspect order identifiers. | Correct tracking number and external reference. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C7 | Verify HMAC. | Lowercase HMAC-SHA256 matches timestamp plus raw body. | **NOT RUN (BE-03)** — `WebhookIT` contains verifier; not run here. |
| C8 | Modify received body and verify again. | Signature no longer matches. | **NOT RUN** — no independent mutation/signature check in this run. |
| C9 | Complete receiver with HTTP 200. | Successful attempt persisted. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C10 | Fail receiver. | Failed/pending attempt persisted. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C11 | Return HTTP 500. | HTTP status and error recorded. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C12 | Wait/make retry due. | Retry schedule and attempt count update. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C13 | Change receiver to HTTP 200. | Next retry succeeds. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C14 | Inspect successful retry. | Delivery becomes delivered; retry metadata is correct. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C15 | Manually retry terminal failure. | Owned failed delivery can be retried. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C16 | Disable webhooks and change status. | No new external send. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C17 | Unsubscribe from event and change status. | Unsubscribed event is not sent. | **NOT RUN (BE-03)** — `WebhookIT`. |
| C18 | Merchant A inspects Merchant B’s delivery. | Other merchant’s record is not disclosed. | **NOT RUN (BE-03)** — backend tests not run. |
| C19 | Merchant A retries Merchant B’s delivery. | Other merchant’s record cannot be retried. | **NOT RUN (BE-03)** — existing `WebhookIT` tests this boundary; not run. |
| C20 | Receiver responds HTTP 400. | Existing retry classification and persisted error/status match policy. | **NOT RUN (BE-03)** — no response-code matrix was run. |
| C21 | Receiver responds HTTP 401. | Existing retry classification and persisted error/status match policy. | **NOT RUN (BE-03)** — no response-code matrix was run. |
| C22 | Receiver responds HTTP 404. | Existing retry classification and persisted error/status match policy. | **NOT RUN (BE-03)** — no response-code matrix was run. |
| C23 | Receiver responds HTTP 429. | Existing retry classification and persisted error/status match policy. | **NOT RUN (BE-03)** — no response-code matrix was run. |
| C24 | Receiver responds HTTP 503. | Existing retry classification and persisted error/status match policy. | **NOT RUN (BE-03)** — no response-code matrix was run. |
| C25 | Receiver times out. | Failure is recorded and handled under the existing retry policy. | **NOT RUN (BE-03)** — no timeout receiver scenario was run. |
| C26 | Receiver refuses the connection or is unavailable. | Failure is recorded and eligible retries remain bounded. | **NOT RUN (BE-03)** — no connection-failure scenario was run. |
| C27 | Receiver recovers after a retryable failure. | An eligible retry succeeds and the existing delivery row reflects recovery. | **NOT RUN (BE-03)** — no recovery scenario was run. |

#### D. Delivery log frontend

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| D1 | Load valid response. | Loading ends; rows appear. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D2 | Reject list request. | Loading ends; retry action appears. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D3 | Return valid records. | Delivery fields render. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D4 | Return no records. | Empty state appears. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D5 | Return invalid metadata/record shape. | Meaningful API error, not stuck loading. | **PASS** — `api.test.ts` validation plus `DeliveryLogTable` error state test. |
| D6 | Change page. | Correct page request and pagination continue to work. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D7 | Select all statuses. | Unfiltered request is used. | **PASS** — initial list request in `DeliveryLogTable.test.tsx`. |
| D8 | Select pending. | `PENDING` filter is sent. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D9 | Select delivered. | `DELIVERED` filter is sent. | **PASS** — `DeliveryLogTable.test.tsx` and `api.test.ts`. |
| D10 | Select failed. | `FAILED` filter is sent. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D11 | Retry failed row. | Retry request and feedback occur. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D12 | Send test event. | Immediate result feedback appears; no fake row appears. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D13 | Poll after new row appears. | New delivery appears without manual refresh. | **PARTIAL** — component test confirms the row refresh; local browser confirmed repeated list polls, but no real webhook row was created in the isolated database. |
| D14 | Poll after retry state changes. | Updated delivered state appears. | **PASS** — `DeliveryLogTable.test.tsx` polls failed-to-delivered. |
| D15 | Change a delivery filter during polling. | Selected filter remains applied. | **NOT RUN** — filter/pagination and polling were tested, but not combined in one case. |
| D16 | Poll while webhook settings are unsaved. | Settings remain unchanged. | **NOT RUN** — settings form is separate from the log loader; no combined browser test. |
| D17 | Return request error. | Safe error message and retry are available. | **PASS** — `DeliveryLogTable.test.tsx`. |
| D18 | Unmount while polling. | Timer is cleaned up; no further poll occurs. | **PASS** — `useApiData.test.ts` verifies cleanup and no overlap. |
| D19 | Use `useApiData` without polling options. | Existing callers make one load and do not schedule refreshes. | **PASS** — `useApiData.test.ts` advances timers and confirms one request/no timer. |
| D20 | A polled request fails temporarily, then the next poll succeeds. | Error is surfaced and subsequent polling recovers. | **PASS** — `useApiData.test.ts` verifies error then successful recovery. |

#### E. Merchant dashboard and orders

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| E1 | Add a merchant order while dashboard is open. | New recent order appears. | **PASS** — `MerchantDashboardPage.test.tsx` returns a new row on poll. |
| E2 | Change recent order status. | New status appears. | **PASS** — dashboard test verifies delivered status pill. |
| E3 | Change active-order count. | Active count refreshes. | **PASS** — dashboard test changes an in-transit count. |
| E4 | Change delivered count. | Delivered count refreshes. | **PASS** — dashboard test changes delivered count. |
| E5 | Change failed count. | Failed count refreshes. | **PASS** — dashboard test changes failed count. |
| E6 | Add successful delivery. | Last successful webhook updates. | **PASS** — dashboard test verifies the new delivery tracking reference. |
| E7 | Compare dashboard and full orders list after change. | Both show consistent backend state. | **PASS locally** — both authenticated pages showed the same 3 seeded merchant orders; no status mutation was performed. |
| E8 | Open order details and change status. | Existing live order behavior remains intact. | **PASS** — full frontend suite includes existing order-detail/live-order tests; no changes made to that path. |
| E9 | Disable external webhook and change status. | Merchant browser still updates. | **NOT RUN** — implementation polls authenticated REST endpoints independently, but end-to-end condition was not executed. |
| E10 | Fail external receiver and change status. | Merchant browser still updates. | **NOT RUN** — implementation is independent of receiver success; end-to-end condition was not executed. |

#### F. Authenticated browser end-to-end workflow

An authenticated local merchant browser session was exercised. The separate admin/courier sessions, new API order, status mutation and external HTTPS receiver workflow were not run. No production order was created or changed.

| ID | Procedure | Expected | Actual / evidence |
|---|---|---|---|
| F1 | Sign in as approved merchant. | Authenticated merchant portal opens. | **PASS locally** — seeded synthetic merchant login returned HTTP 200 and opened `/merchant`; this is not hosted verification. |
| F2 | Generate/use test API key. | Test key available without disclosure. | **NOT RUN**. |
| F3 | Configure test webhook. | HTTPS endpoint and subscriptions save. | **NOT RUN**. |
| F4 | Create API order. | Test order created. | **NOT RUN**. |
| F5 | Check automatic dashboard listing. | New order appears without refresh. | **NOT RUN** — component equivalent passed; browser workflow not run. |
| F6 | Admin assigns courier. | Normal dispatch workflow succeeds. | **NOT RUN**. |
| F7 | Courier advances parcel through Created, Picked Up, In Transit, Out for Delivery and Delivered using supported transitions. | Each permitted status transition succeeds. | **NOT RUN** — no authenticated admin/courier sessions. |
| F8 | External receiver checks signature. | Signed event received and validated. | **NOT RUN** — user-provided evidence was not independently repeated. |
| F9 | Merchant dashboard checks status. | Updated status appears automatically. | **NOT RUN** — component equivalent passed. |
| F10 | Merchant delivery log checks row. | Delivery appears automatically. | **PARTIAL** — authenticated page rendered the empty state and made repeated list requests; there was no persisted test row to observe appearing. |
| F11 | Advance to delivered. | Final delivered status appears. | **NOT RUN**. |
| F12 | Check successful-delivery counts. | Counts agree with persisted records. | **NOT RUN**. |
| F13 | Cause external webhook failure. | Failed attempt is recorded. | **NOT RUN**. |
| F14 | Check retry behavior. | Retry is visible and scheduled as configured. | **NOT RUN**. |
| F15 | Recover receiver. | Retry succeeds. | **NOT RUN**. |
| F16 | Verify final record and status. | Merchant UI and receiver show consistent final state. | **NOT RUN**. |

**Environment notes:** `npm ci` succeeded but reported Node `v22.16.0`, below the frontend manifest’s `^22.22.2 || >=24.15.0` engine range. Tests, lint and build nevertheless completed successfully with that runtime. `npm ci` also reported 29 dependency audit findings (26 moderate, 2 high, 1 critical); no audit remediation was attempted, and this work did not alter dependency manifests or lockfiles.

## Webhook evidence (sanitized)

The following is a representative payload shape, based on the provided hosted evidence and the existing DTO/event implementation. Identifiers are redacted; the request was not recaptured during this run.

```json
{
  "type": "PARCEL_STATUS_CHANGED",
  "trackingNumber": "<redacted>",
  "externalOrderReference": "<redacted>",
  "previousStatus": "OUT_FOR_DELIVERY",
  "newStatus": "DELIVERED"
}
```

The sender implementation computes the lowercase hexadecimal HMAC-SHA256 digest over `timestamp + "." + rawBody`, sets `Content-Type: application/json`, `X-SwiftDrop-Timestamp` and `X-SwiftDrop-Signature` ([WebhookDeliverySender.java](../backend/src/main/java/com/swiftdrop/merchant/service/WebhookDeliverySender.java#L66)). The real-HTTPS-receiver integration test recomputes this signature from the actual received body ([WebhookIT.java](../backend/src/test/java/com/swiftdrop/merchant/WebhookIT.java)). These implementation and test facts were inspected; signature verification was **not rerun** in this environment.

The following are sanitized examples of the DTO/schema contracts, **not captured hosted responses**:

```json
{
  "content": [
    {
      "deliveryId": "<uuid>",
      "parcelId": "<uuid>",
      "eventType": "PARCEL_STATUS_CHANGED",
      "status": "DELIVERED",
      "retryCount": 0,
      "lastHttpStatus": 200,
      "deliveredAt": "<ISO-8601 UTC>",
      "createdAt": "<ISO-8601 UTC>"
    }
  ],
  "totalPages": 1,
  "totalElements": 1,
  "size": 10,
  "number": 0
}
```

This illustrates direct Spring `Page` top-level metadata as expected from the controller signature. The frontend converts it to its internal `{ content, page: { size, number, totalElements, totalPages } }` shape. The authenticated local response had zero elements; the new `WebhookIT` assertion for a populated response was not run.

```json
{
  "status": "FAILED",
  "retryCount": 6,
  "lastHttpStatus": 503,
  "nextRetryAt": null,
  "lastErrorMessage": "Webhook endpoint returned HTTP 503"
}
```

The existing retry test covers a pending retry becoming delivered after a successful receiver response; the final failed example represents the terminal-failure state from the existing retry policy. Neither record was produced during this run.

No signing secret, API key, signature value, live delivery ID or hosted merchant data is included in this report.

## Live-update architecture

- Merchant dashboard and orders list use controlled **five-second polling** of the existing authenticated merchant REST APIs.
- The delivery log uses the same polling interval for the selected page and status.
- Polling schedules the next request only after the current request settles; no additional polling request runs while that poll is in flight. Timers are cleaned up on unmount and obsolete query results are ignored.
- The dashboard refresh includes API-key/webhook status and the latest successful delivery. User-entered webhook settings are not polled or overwritten.
- Order details continue to use the existing tracking-number status stream and quiet REST reload (`useLiveOrder`); no new stream endpoint was added.
- External webhooks remain signed outbound server-to-server POSTs. Browser polling does not depend on external webhook success, endpoint availability or the webhook enabled flag.

## Regression results and remaining issues

- All frontend tests, lint, formatting and production build passed (results above).
- Fresh Java 25 backend compilation and all 973 unit tests passed. Testcontainers/Failsafe workflows covering merchant ownership, API-key integration, order creation/pricing, webhook settings persistence, HMAC, retries, delivery persistence and full courier/admin status changes were not run.
- Local authenticated merchant sign-in, dashboard/orders/delivery pages, the live delivery page/filter and direct Page response were verified against isolated synthetic data. No order or parcel status was changed, and no webhook test event was sent.
- The hosted delivery endpoint requires authentication; production pagination JSON and data remain unverified. Re-run the supplied GETs with an approved test merchant token.
- The full authenticated multi-role browser workflow was not run. The user-provided evidence of an external webhook receiving status changes is retained as supplied evidence only, not treated as an independently rerun test.
- `WebhookDeliveryResponse` currently does not include `trackingNumber`; the table falls back to `parcelId` when that optional field is absent. This does not block row display or pagination, but the label may show a parcel UUID until the API exposes a tracking number.
- No migration or persistent application configuration change was made. The isolated local runtime was temporary; no production backend runtime, commit, push, merge, branch switch or deployment was performed.
- The pre-existing `docs/API_CONVENTIONS.md` worktree modification was left untouched.

## Manual hosted verification guide

Use an approved **test merchant** and a disposable HTTPS receiver. Do not expose the signing secret or API key in screenshots, logs or this report.

1. Deploy the frontend build containing these changes; no database migration or backend runtime change is required.
2. Sign in as the approved test merchant and open `/merchant/delivery-updates`.
3. Configure the authorized HTTPS receiver, select parcel status changes, enable delivery, save, and use **Send test event**. Confirm immediate success/failure feedback. A test event should not add a parcel delivery row.
4. With the merchant’s authenticated session, request:
   - `GET /api/v1/merchant/webhook/deliveries?page=0&size=10`
   - `GET /api/v1/merchant/webhook/deliveries?page=0&size=10&status=DELIVERED`
   Confirm HTTP 200, inspect whether the response has direct top-level or nested pagination metadata, confirm only the signed-in merchant’s rows appear, and compare the results with the page.
5. Create one order using the existing approved test API key and a unique external order reference. Confirm it appears on the dashboard and orders page without manual refresh.
6. Through the normal admin/courier workflow, advance only that test parcel. Confirm dashboard status/counts and the delivery log update within the polling interval. Confirm the external receiver independently gets the signed status event.
7. Use a controlled test receiver response to produce a webhook failure, then allow or trigger the existing retry. Confirm the same delivery row moves through its existing pending/failed/retried state without creating duplicate rows.
8. Disable external webhook delivery or make the receiver unavailable in this test configuration; separately change a parcel status and confirm the merchant browser still updates through REST polling.
9. Verify filters and pagination remain selected during refresh, then navigate away and confirm polling stops. Never use a real customer delivery for this verification.

## Deployment considerations

- **Frontend:** rebuild and deploy the frontend assets. No dependency or environment-variable change is required.
- **Backend runtime:** no backend production behavior changed; the `CourierService` and `MerchantWebhookController` source diffs remove unused imports only. The backend test diffs add regression assertions or warning cleanup. Fresh Java 25 compilation and unit tests passed; run the Failsafe/Testcontainers suite under Java 25 before release.
- **Database:** no schema change or migration.
- **Hosted verification:** requires an approved test merchant session to access the delivery-log API and verify the actual serialized response.

## Final answers

1. **Is the delivery-log loading issue completely resolved?** The source-level contract mismatch and stuck-loading path are fixed and covered by frontend tests. The local authenticated page and direct backend response were also verified. Hosted/deployed behavior remains **unconfirmed**.
2. **Do merchant order statuses update without manual refresh?** Five-second REST polling is implemented, unit-tested and observed in the local browser. A real parcel status change through the admin/courier workflow was **not run**.
3. **Do dashboard counts update automatically?** Component tests cover changed counts, and local browser polling requests were observed. A live count change and hosted behavior were **not verified**.
4. **Does the delivery log update automatically?** Repeated local browser requests and selected-status filtering were observed; polling/recovery/timer cleanup pass frontend tests. No persisted webhook row was available to observe changing.
5. **Do successful webhooks work end to end?** **Not verified** — backend unit tests passed, but the Failsafe HTTPS receiver workflow and actual signature validation were not run.
6. **Are failed webhooks handled correctly?** **Unverified** — HTTP 4xx/5xx, timeout and connection-refusal scenarios were not run.
7. **Does the existing retry mechanism work correctly?** **Unverified end to end** — unit tests passed, but retry scheduling/recovery, response-code matrix and cross-merchant retry authorization require the unrun integration suite.
8. **Does the Merchant Order API work end to end?** **Unverified end to end** — backend compilation/unit tests passed, but API-key order creation and persistence integration tests were not run.
9. **Do webhook settings work correctly?** The local page loaded its default unconfigured state. Save/enable, HTTPS validation, rotation and browser reload persistence were **not tested**.
10. **Are merchant isolation and security preserved?** No authentication, authorization, API-key, secret or merchant-scoping implementation was changed. Backend unit tests passed and the isolated unauthenticated list returned 401; two-merchant isolation tests remain **unexecuted**, so isolation is not certified.
11. **Do other members’ functionalities remain unchanged and working?** No unrelated production business logic was changed; the two non-Member-9 code edits are import/test-warning cleanups only. Frontend and backend unit suites pass; backend integration and real multi-role workflows remain **unverified**.
12. **Are there remaining bugs or unverified behavior?** Yes: Failsafe/Testcontainers integration, hosted authenticated response verification, full status-change workflow, signed receiver, retries and multi-merchant isolation. `WebhookDeliveryResponse` also lacks `trackingNumber`, so the UI may fall back to displaying the parcel UUID.
13. **Which files should be included in the Member 9 commit?** Include the Member 9 implementation/tests and its validation report: `MerchantWebhookController.java`, `WebhookIT.java`, `OrderApiServiceTest.java`; the merchant dashboard/orders page and their tests; webhook `api.ts` and `DeliveryLogTable.tsx`; `useApiData.ts`; and the three new frontend test files. Treat the full-project validation report as a separate validation deliverable unless the team wants it committed too. Exclude `CourierService.java`, `ParcelServiceTest.java` and the pre-existing `docs/API_CONVENTIONS.md` change.
14. **Is it safe to commit to the feature branch?** Not from this checkout: it is on `main`. Fresh Java 25 compilation and unit tests passed, but first move/apply only Member 9 changes to the intended feature branch, exclude unrelated edits, and review the staged diff. A commit would not mean release approval.
15. **Is it ready to merge or deploy?** **No.** Wait for the Failsafe/Testcontainers integration suite and authenticated hosted end-to-end verification.
16. **Were a commit, push, merge, deployment or branch switch performed?** **No.** The checkout remained on `main`; no commit, push, merge or deployment was performed.

## Final recommendation

**NOT READY FOR RELEASE.** Frontend checks, fresh Java 25 backend compilation/unit tests, and partial isolated merchant runtime checks passed. Release validation still requires Failsafe/Testcontainers integration tests and authenticated hosted verification of the delivery list, order workflow, webhooks, retries and merchant isolation. No commit, push, merge, branch switch or deployment was performed.
