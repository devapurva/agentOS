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

Open <http://localhost:3000> after starting the development server. The root route intentionally renders no product UI yet; it is present only as the minimal App Router entry point.

## Architecture

```text
src/
	app/
		(auth)/           # Reserved for future authentication routes; no auth today
		(dashboard)/      # Reserved for the future signed-in application shell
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
		agents/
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

## 20-day development roadmap

The detailed implementation plan can evolve as requirements are validated. The intended sequence is:

1. **Day 1 — Foundation (complete):** scaffold, TypeScript, styling, linting, architecture, and documentation.
2. **Days 2–4 — Product shell:** responsive design system, shared layout primitives, and initial navigation structure.
3. **Days 5–8 — Agent studio:** agent configuration and lifecycle workflows.
4. **Days 9–12 — Execution operations:** run initiation, history, status, and monitoring surfaces.
5. **Days 13–15 — Analytics and settings:** operational insights and workspace configuration.
6. **Days 16–18 — Integrations and quality:** authentication, persistence, and AI-provider integration as separately planned milestones.
7. **Days 19–20 — Hardening:** accessibility, responsive QA, tests, production readiness, and deployment preparation.

Only Day 1 foundation work is included in this repository state.
