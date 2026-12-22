# AgentOS — AI Agent Operations Studio

AgentOS is a SaaS platform planned for creating, configuring, executing, and monitoring AI agents. This repository contains the application foundation, framework, styling/tooling configuration, shared architecture, and Supabase database schema. Authentication, database-backed agent CRUD, and AI provider integrations are not implemented yet.

## Product objectives

- Provide a clear workspace for defining and managing AI agents.
- Support agent execution with visibility into runs and outcomes.
- Surface operational analytics and configuration in a cohesive studio.
- Grow through modular features while retaining a responsive, accessible UI foundation.

## Technology stack

- Next.js App Router with React Server Components by default
- React and TypeScript (strict mode)
- Tailwind CSS v4
- shadcn/ui configuration (components are added only when needed)
- Lucide React icons
- ESLint
- npm and Git

Supabase browser/server client utilities and a database migration are provided; authentication and application data access are not connected yet.

## Requirements

- Node.js 20.9 or later (use an active LTS release)
- npm (bundled with Node.js)

The verified Node.js version is recorded in `.nvmrc` for version managers that support it.

## Installation

```sh
npm install
```

## Development commands

```sh
npm run dev       # Start the local development server
npm run lint      # Run ESLint
npm run typecheck # Check TypeScript types
npm run build     # Create a production build
npm start         # Serve the production build (after npm run build)
```

Open <http://localhost:3000> after starting the development server. The root route redirects to `/dashboard`.

## Supabase database foundation

The browser and server Supabase clients use the public project URL and publishable key. Define these variables in the ignored `.env.local` file; use your Supabase project's values locally, and never put credentials in this README or commit them:

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

The clients report a clear error if either variable is missing. No service-role key is used. `.env.local` is ignored by Git.

### Apply the database migration

1. Open the Supabase project Dashboard and select **SQL Editor**.
2. Open `supabase/migrations/20261222000000_database_foundation.sql` in this repository.
3. Paste the complete migration into a new SQL Editor query and run it once.
4. Confirm it completes successfully; this creates `profiles`, `agents`, `executions`, their indexes, timestamp triggers, and RLS policies. It does not create a profile automatically or insert sample records.

### Verify tables and RLS

In the SQL Editor, check the three tables and whether RLS is enabled:

```sql
select schemaname, tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('profiles', 'agents', 'executions')
order by tablename;
```

All three `rowsecurity` values should be `true`. Check the policies and their roles/commands:

```sql
select schemaname, tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('profiles', 'agents', 'executions')
order by tablename, policyname;
```

The policies should target `authenticated`, with no anonymous policies.

### Schema and Agent field mapping

- `agents` stores the core `Agent` fields as columns: `name`, `description`, `iconId` → `icon_id`, `status`, `provider`, and `model`. Database UUIDs and timestamps map to `id`, `createdAt`, and `updatedAt`.
- `configuration` is nullable JSONB and preserves the complete optional `AgentConfiguration`: `category`, `systemInstructions`, `temperature`, `maxOutputTokens`, `responseStyle`, `structuredResponses`, `webResearch`, and `conversationContext`. When present, a database CHECK requires exactly these keys and validates their types, enum values, and the application's temperature/token bounds.
- `tasks`, `lastActive`, `successRate`, and `updated` are UI/metric display values, not agent configuration or persisted execution records. Mock `history` entries are not copied; future execution rows represent the same concepts through `task_description`, timestamps, `duration_ms`, and `status`.
- `executions` records task description, input/output/error, status, start/completion times, duration, and optional input/output/total token counts. Its planned lifecycle vocabulary is `pending` (queued), `running`, `succeeded`, `failed`, or `cancelled`; the last three are terminal outcomes. These persisted states are distinct from the existing dashboard's mock display labels.

These clients and tables establish the foundation only; existing agent management continues to use its current mock data and browser storage.

## Agents management

The Agents workspace is available at `/agents`, with detail pages at `/agents/[id]`. Search and status filters run locally against agent data stored in versioned browser `localStorage`. Creation, editing, duplication, deletion, and Active/Inactive status changes are managed in the shared Agents provider. If browser storage is unavailable or a write fails, changes remain available for the current session and the UI reports that they were not saved; unreadable stored data is left untouched. Agent status is configuration only and does not start or stop an execution process. Execution metrics remain sample data, and the UI is not connected to the Supabase database or an AI provider.

## Architecture

```text
src/
	app/
		(auth)/           # Reserved for future authentication routes; no auth today
		(dashboard)/      # Dashboard shell and workspace routes
		api/              # Reserved for future server endpoints
		globals.css       # Tailwind CSS entry point and global design tokens
		layout.tsx        # Root document, shared styles, and metadata
		page.tsx          # Intentionally empty initial route
	components/
		ui/               # shadcn/ui primitives, added on demand
		layout/           # Reusable application shell pieces
		shared/           # Cross-feature components
	features/
		dashboard/
		agents/           # Listing, detail, and session-only creation UI
		executions/
		analytics/
		settings/         # Feature-specific modules, kept isolated
	hooks/              # Reusable React hooks
	lib/
		constants.ts      # App-wide constants
		utils.ts          # Shared class-name utility
		supabase/         # Browser/server clients and environment validation
	types/              # Shared TypeScript types
	config/             # Centralized configuration
supabase/
	migrations/          # Version-controlled database migrations
public/
	images/             # Static image assets
	icons/              # Static icon assets
```

Directories that are not in use yet contain only `.gitkeep` markers. Feature ownership is grouped under `src/features`, while Next.js route entry points remain under `src/app`; this keeps routing and domain logic separate as the project grows.
