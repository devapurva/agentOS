# AgentOS — AI Agent Operations Studio

AgentOS is a SaaS platform for creating, configuring, and running AI agents. Playground conversations are session-local; persisted execution history and monitoring remain planned. Email/password authentication and Supabase-backed agent CRUD are implemented.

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

Supabase browser/server client utilities provide email/password authentication and session handling. Supabase PostgreSQL is the source of truth for authenticated users' agent records.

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

Open <http://localhost:3000> after starting the development server. The root route redirects to `/dashboard`, which requires authentication.

## Supabase database foundation

The browser and server Supabase clients use the public project URL and publishable key. Define these variables in the ignored `.env.local` file; use your Supabase project's values locally, and never put credentials in this README or commit them:

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

The clients report a clear error if either variable is missing. No service-role key is used. `.env.local` is ignored by Git.

### AI provider integration

The authenticated `POST /api/ai/respond` endpoint accepts a `prompt` string (up to 4,000 characters) and, for an agent run, its saved `agentId` plus optional conversation messages. The server loads the selected user's saved provider, model, instructions, temperature, output-token limit, and structured-response setting; browser-supplied model names, instructions, and secrets are not accepted. The response remains `{ "data": { "response": "...", "provider": "mock" }, "error": null }` or a sanitized error object. Configure these server-only variables in `.env.local`:

```text
AI_PROVIDER=gemini
GEMINI_API_KEY
GEMINI_MODEL=gemini-3.8-flash
```

Set `AI_PROVIDER=mock` to use the deterministic local provider. If `AI_PROVIDER` is unset, the endpoint uses mock mode. When Gemini is selected, a missing key or provider failure is reported as a sanitized error and does not switch providers. Gemini agent runs map the saved Google model choice to its supported Gemini model ID; other saved providers are available with the mock provider only. Never prefix the Gemini key with `NEXT_PUBLIC_` or expose it to client code.

### Configure Supabase Auth redirects

In the Supabase Dashboard, open **Authentication → URL Configuration**:

1. Set the local **Site URL** to `http://localhost:3000`.
2. Add `http://localhost:3000/auth/callback` to the allowed **Redirect URLs**.
3. For each deployed environment, add its exact callback URL, such as `https://your-domain.example/auth/callback`, and set the appropriate Site URL.

Signup email links return to `/auth/callback`; that route exchanges the authorization code for a session. Do not allow arbitrary redirect URLs.

### Apply the database migration

1. Open the Supabase project Dashboard and select **SQL Editor**.
2. Open `supabase/migrations/20261222000000_database_foundation.sql` in this repository.
3. Paste the complete migration into a new SQL Editor query and run it once.
4. Confirm it completes successfully; this creates `profiles`, `agents`, `executions`, their indexes, timestamp triggers, and RLS policies. It does not insert sample records.

### Profile creation trigger migration

The separate migration `supabase/migrations/20261222010000_create_profile_on_signup.sql` creates a profile row after a new Auth user is inserted. It is intentionally not applied automatically. Review the complete SQL before running it manually in the Supabase SQL Editor; without this trigger, signups still work but do not automatically populate `public.profiles`.

### Workflows migration

`supabase/migrations/20261230000000_workflows.sql` creates the `workflows` table used by the visual builder at `/workflows`, with owner-only RLS policies. It is not applied automatically: review it, then run it once in the Supabase SQL Editor. Until then, the Workflows pages show an error state. Workflows can be designed and saved, but not run yet.

`npm run test:db` executes the workflow migrations against PGlite (PostgreSQL 17 compiled to WebAssembly, in memory; no Docker or Supabase project needed) and checks their constraints, triggers, functions and RLS policies. It also runs as part of `npm test`. Supabase's `auth` schema and roles are stand-ins there, so it does not replace verification against a real Supabase database.

### Workflow runs migration

`supabase/migrations/20270101000000_workflow_runs.sql` creates `workflow_runs` and `workflow_run_events`, the storage for workflow execution history. Signed-in users can read their own rows; all writes go through the migration's database functions. Nothing in the application uses it yet.

It is not applied automatically and requires `20261230000000_workflows.sql` and `20261231000000_workflow_node_config.sql` to have been applied first. Review it, then run it once in the Supabase SQL Editor.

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

- `agents` stores the core `Agent` fields as columns: `name`, `description`, `iconId` → `icon_id`, `status`, `provider`, and `model`. Database-generated UUIDs and timestamps map to `id`, `createdAt`, and `updatedAt`.
- `configuration` is nullable JSONB and preserves the complete optional `AgentConfiguration`: `category`, `systemInstructions`, `temperature`, `maxOutputTokens`, `responseStyle`, `structuredResponses`, `webResearch`, and `conversationContext`. When present, a database CHECK requires exactly these keys and validates their types, enum values, and the application's temperature/token bounds.
- `tasks`, `lastActive`, `successRate`, `updated`, and `history` are UI/metric display values, not agent columns. Until execution data is connected, the UI uses neutral display defaults (zero/blank metrics, not-connected activity, and empty history); it does not persist these values. Future execution rows represent those concepts through `task_description`, timestamps, `duration_ms`, and `status`.
- `executions` records task description, input/output/error, status, start/completion times, duration, and optional input/output/total token counts. Its planned lifecycle vocabulary is `pending` (queued), `running`, `succeeded`, `failed`, or `cancelled`; the last three are terminal outcomes. These persisted states are distinct from the existing dashboard's mock display labels.

Authentication uses Supabase email/password sessions. The browser repository verifies the current Supabase user before each agent operation and supplies that verified user ID for writes. The existing authenticated RLS policies remain the database security boundary for reads and writes; the frontend's user filter is not a substitute for RLS.

## Agents management

The Agents workspace is available at `/agents`, with detail pages at `/agents/[id]`. Search and status filters run locally against the authenticated user's successfully loaded Supabase agent collection. Creation, editing, duplication, deletion, and Active/Inactive status changes persist through the shared Agents provider and the `public.agents` repository.

The Supabase agent collection starts empty: existing browser-local agent data is not read, imported, or deleted. That unused local data remains untouched. Theme preference storage remains separate in browser `localStorage`. Agent records are owned by their authenticated Supabase user, and the existing RLS policies enforce user isolation. Agent status is configuration only and does not start or stop an execution process. The Playground runs an agent using its saved configuration with the mock provider or supported Gemini models; conversations and executions are not persisted.

## Architecture

```text
src/
	app/
		(auth)/           # Login and signup routes
		auth/callback/    # Email-confirmation code exchange
		(dashboard)/      # Dashboard shell and workspace routes
		api/              # Authenticated server endpoints
		globals.css       # Tailwind CSS entry point and global design tokens
		layout.tsx        # Root document, shared styles, and metadata
		page.tsx          # Redirects to the dashboard
	proxy.ts            # Refreshes Supabase sessions and preserves auth cookies
	components/
		ui/               # shadcn/ui primitives, added on demand
		layout/           # Reusable application shell pieces
		shared/           # Cross-feature components
	features/
		dashboard/
		agents/           # Supabase-backed listing, detail, and CRUD UI
		executions/
		analytics/
		settings/         # Feature-specific modules, kept isolated
	hooks/              # Reusable React hooks
	lib/
		constants.ts      # App-wide constants
		utils.ts          # Shared class-name utility
		ai/               # Server-only AI provider abstraction and implementations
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
