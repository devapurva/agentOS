# AgentOS — AI Agent Operations Studio

AgentOS is a SaaS platform planned for creating, configuring, executing, and monitoring AI agents. This repository is the Day 1 foundation: framework, styling/tooling configuration, shared architecture, and project documentation. Product features and external integrations are intentionally not implemented yet.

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

No authentication, database, Supabase, or AI provider is connected in this initialization.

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

## Agents management

The Agents workspace is available at `/agents`, with detail pages at `/agents/[id]`. Search and status filters run locally against agent data stored in versioned browser `localStorage`. Creation, editing, duplication, deletion, and Active/Inactive status changes are managed in the shared Agents provider. If browser storage is unavailable or a write fails, changes remain available for the current session and the UI reports that they were not saved; unreadable stored data is left untouched. Agent status is configuration only and does not start or stop an execution process. Execution metrics remain sample data, and there is no database or provider connection.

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
	types/              # Shared TypeScript types
	config/             # Centralized configuration
public/
	images/             # Static image assets
	icons/              # Static icon assets
```

Directories that are not in use yet contain only `.gitkeep` markers. Feature ownership is grouped under `src/features`, while Next.js route entry points remain under `src/app`; this keeps routing and domain logic separate as the project grows.
