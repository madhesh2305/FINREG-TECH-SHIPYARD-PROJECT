# FinRegTech ShipYard

### A project cockpit for financial crime compliance

FinRegTech ShipYard brings compliance project planning, regulatory traceability, advisor collaboration, audit evidence, and source-grounded AI into one workspace. Builders can organize a project, understand its regulatory context, invite qualified advisors, record decisions, and track readiness. Advisors work only with projects and requirements made available to them. Administrators oversee platform users and regulatory sources.

> **Prototype and UAT notice**  
> This repository documents a prototype and its test work. Regulatory information and AI-generated responses support review; they are not legal advice, a compliance certification, or a substitute for qualified human judgment. Regulatory applicability and source approval must be confirmed through the product's governance process.

---

## At a glance

| Area | What it does |
|---|---|
| Builder workspace | Creates compliance projects, reviews mapped requirements, invites advisors, manages evidence, records decisions, and monitors readiness. |
| Advisor workspace | Accepts project invitations, reviews permitted project requirements, submits advice, and responds to clarification requests. |
| Admin workspace | Manages users and roles, oversees projects, reviews regulatory source records, and inspects platform audit information. |
| Backend API | Provides authentication, authorization, project workflows, persistence, audit records, regulatory services, and the controlled AI/RAG gateway. |
| ABC Shield AI/RAG | Retrieves relevant evidence from configured regulatory and project collections and returns structured findings with source references for human review. |

## Why this project exists

Compliance work often spans project plans, regulatory references, advisor emails, evidence files, and decision logs. ShipYard is designed to connect those activities while preserving traceability:

- Keep project scope, jurisdiction, and regulatory requirements together.
- Let Builders and Advisors collaborate through explicit, project-scoped access.
- Link advice and AI findings to supporting sources where available.
- Record decisions and activity so that reviewers can understand what happened.
- Treat missing, unapproved, or conflicting evidence as a reason for review rather than as permission to invent an answer.

## Product areas

### Builder / Project Owner

The Builder creates a project with a type, jurisdiction, description, and optional regulatory scope. The workspace can include:

- Project overview, workflow, documents, and audit trail.
- Regulatory requirement catalogue and source provenance.
- Advisor discovery, invitations, and project access management.
- Advisor advice, clarification, and separate Builder decisions.
- AI/RAG query and evidence review.
- Readiness tracking and a curated tools directory.

### Compliance Advisor

The Advisor configures an expertise profile, receives project invitations, and accepts access explicitly. Once access is active, the Advisor can review the permitted project requirements and shared resources, submit requirement-linked advice, and answer clarification requests.

Expertise is not itself project access. Project membership and permissions must be enforced by the backend.

### Platform Administrator

The Admin workspace supports platform-level operations such as user and role administration, project oversight, regulatory source management, invitation monitoring, audit review, and platform health visibility. Admin privileges do not automatically grant access to private project content.

## Architecture

```mermaid
flowchart LR
    U[Builder, Advisor, Admin] --> FE[React frontend<br/>Vite :5173]
    FE -->|Authenticated REST API| BE[FastAPI backend :8000]
    BE --> DB[(PostgreSQL :5432)]
    BE -->|Signed internal requests<br/>project and tenant authorization| RAG[ABC Shield AI/RAG :8001]
    RAG --> V[(ChromaDB collections)]
    RAG --> L[Configured language model<br/>for example local Ollama]
```

The frontend communicates with the backend. The backend is responsible for identity, permissions, persistence, and request authorization before calling AI/RAG. AI/RAG should not be exposed as a direct browser API for project data. Internal service credentials belong in server-side environment configuration and must never be committed or placed in frontend code.

### Typical request flow

1. A user signs in and receives an authenticated session.
2. The frontend calls the backend with the user's session and the relevant project context.
3. The backend checks role, project membership, and object-level permissions.
4. The backend reads or writes the authorized project data in PostgreSQL.
5. For an AI/RAG request, the backend sends an authenticated, scoped request to the AI/RAG service.
6. AI/RAG returns evidence and response metadata; the application presents the result for human review.
7. Relevant project actions are recorded in the audit trail according to the configured event policy.

## Regulatory data and evidence

The regulatory catalogue is intended to retain source metadata such as authority, jurisdiction, official reference, version, applicability notes, and validation state. A project requirement should be traceable to its supporting source.

Keep these concepts distinct:

- **Source validation** describes review of the source record.
- **Provenance** describes where information came from and how it is referenced.
- **Project applicability** describes whether a requirement is relevant to a particular project.
- **Compliance status or sign-off** is a project governance decision.

For example, the UAT materials discuss UK requirements such as REQ-001, REQ-002, and REQ-004, and an EU Travel Rule item REQ-003. The correct assignment depends on the current project, jurisdiction, scope, and approved mapping. Confirm those mappings in the running environment before relying on them.

## AI/RAG principles

The AI/RAG module is designed to retrieve from configured approved regulatory material and authorized project documents, then return evidence and citations for human assessment.

- A retrieved passage is not automatically an approved source.
- A citation should identify its real source and relevant reference metadata.
- If suitable evidence is missing or conflicting, the workflow should say so and may require human review.
- AI output does not make the final legal or compliance decision.
- Public regulatory collections and tenant/project document collections must remain isolated according to authorization rules.
- Provider, model, corpus, and environment can change the result; record them when capturing test evidence.

## Repository and module links

The team has used a shared GitHub project repository with module branches. Branch names can change; verify the current branch and commit before handing off or deploying.

- **Repository:** [FINREG-TECH-SHIPYARD-PROJECT](https://github.com/madhesh2305/FINREG-TECH-SHIPYARD-PROJECT)
- Backend branch: `feature/vishal-backend`
- Frontend branch: `feature/harshini-frontend`
- AI/RAG branch: `ai-rag`

Project guides, implementation handoffs, UAT reports, and test evidence should be stored in the team's shared Drive folder. Keep this README alongside those materials as the entry point.

## Technology overview

The handover documentation describes the following stack:

- **Frontend:** React and Vite.
- **Backend:** Python, FastAPI, SQLAlchemy, and Alembic.
- **Database:** PostgreSQL.
- **AI/RAG:** Python FastAPI service, ChromaDB, and sentence-transformer embeddings.
- **Model runtime:** configured provider varies by environment; handover reports include local Ollama/Qwen3 and mock-provider test runs.

Use the dependency manifests and deployment runbook in the repository as the source of truth for exact versions and machine setup.

## Local development

The documented local ports are:

| Service | Local port |
|---|---:|
| Frontend | `5173` |
| Backend API | `8000` |
| AI/RAG service | `8001` |
| PostgreSQL | `5432` |
| Ollama, when used | `11434` |

### Prerequisites

- Git and Node.js for the frontend.
- The Python versions specified by the backend and AI/RAG dependency/setup guides. The handover uses separate Python environments for these services.
- PostgreSQL configured for the application.
- The configured AI/RAG runtime and model, when running live AI queries.
- Environment files created locally from the provided examples, with secrets supplied securely and kept out of Git.

### Startup sequence

Start PostgreSQL and any required model runtime first, then start AI/RAG, the backend, and the frontend. The exact commands and environment variables can vary by checkout and operating system; follow the repository's deployment/environment setup guide rather than copying another developer's secret configuration.

Typical local addresses:

- Frontend: `http://localhost:5173`
- Backend health: `http://127.0.0.1:8000/health`
- AI/RAG health: `http://127.0.0.1:8001/api/v1/health`

Do not run migrations, seed data, or destructive database operations against a shared UAT database without its owner's approval and an approved backup plan.

## Testing and verification

The handover package records backend, frontend, AI/RAG, security, and live end-to-end testing. These results are snapshots from specific dates and environments, not a guarantee that every machine or deployment is currently healthy.

Reported results include:

- Backend: a recorded run had 237 of 238 tests pass; one failure was attributed to a random test-data collision, and a targeted persistence suite passed on rerun.
- Frontend: 34 Node tests passed; the Vite build succeeded; lint reported zero errors and warnings were recorded.
- AI/RAG: one report records 957 of 957 automated tests using a mock provider and temporary stores. Another report lists 984, so confirm the command and commit associated with each count before quoting a single total.
- Live AI/RAG: a separate report records 11 of 11 Qwen3 end-to-end scenarios passing in an isolated environment.
- Security: recorded cases include successful authentication and project isolation checks, alongside historical blocked or failed cases that require current-status confirmation.

When reporting a test, include the date, commit, environment, test identity/role, project scope, expected result, actual result, status, and sanitized evidence. Never include passwords, access tokens, API keys, or full database connection strings.

## Known limitations and status notes

The project handoffs identify the following items as requiring confirmation or follow-up. Their current status may have changed since the handoff; check the latest issue register before treating any item as open or resolved.

- Primary UAT database migrations 002 and 003 were reported as pending database-owner action. Confirm the current schema and owner approval.
- Some teammates experienced local environment or dependency issues even though the corresponding services ran on their owners' machines.
- The AI/RAG active provider and corpus must be verified in the target environment. A mock-provider test does not prove live model inference.
- Historical UAT identified mismatches in dashboard counts, invitation status, regulatory mapping, resource actions, and fallback behavior. Confirm fixes with current-build evidence.
- Additional product requests include advisor expertise verification, project details before invitation acceptance, failed-login lockout policy, and AI audit-log scope. Treat these as requirements until implementation is confirmed.
- Formal SME sign-off and production readiness should not be claimed unless the responsible reviewers have recorded approval.

## Team contributions

| Contributor | Responsibility |
|---|---|
| **Amritha** | Project management and QA coordination: UAT planning, defect tracking, follow-up, and consolidation of project status and evidence. |
| **Vishal** | Backend API, database, authentication and authorization, project workflows, audit, and AI/RAG gateway integration. |
| **Harshneet** | Frontend implementation. |
| **Nivash** | UI framework, wireframes, and project documentation. |
| **Mahadesh** | Regulatory data preparation. |
| **Padma** | AI/RAG service, retrieval and corpus, provider/model configuration, citations, and tenant/project isolation. |
| **Sanjay** | Cybersecurity findings, access-control guidance, and documented security testing. |

## How to report an issue

For each issue, record:

1. Issue ID and affected module.
2. Date, environment, branch/commit, and test role.
3. Project or test record identifier (never a secret).
4. Steps to reproduce.
5. Expected and actual results.
6. Status: **Passed**, **Failed**, **Blocked**, or **Not Run**.
7. Sanitized screenshot, response, or log reference.
8. Owner and agreed next action, if any.

## Project status statement

FinRegTech ShipYard has a documented multi-role workflow and substantial implementation and test evidence across its frontend, backend, regulatory, cybersecurity, and AI/RAG modules. The latest demo recap reported the core project and regulatory flows working in the demo environment. Remaining status statements should be based on current, environment-specific evidence, especially for database migrations, model-provider configuration, regulatory mapping, and security retests.

---

*FinRegTech ShipYard — project overview and contributor handoff. Update this README when module ownership, branches, deployment instructions, or verified test status changes.*
