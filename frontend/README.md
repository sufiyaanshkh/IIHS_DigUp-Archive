# IIHS Media Archive Frontend

Next.js 16 App Router frontend for the IIHS Media Archive, connected to the FastAPI backend (`/api/*`) for semantic archive search, media browsing, uploads, indexing status, authentication, and people/face review workflows.

## Stack

- Next.js 16 + React 19 + TypeScript
- Tailwind CSS 4 with local Radix UI primitives and Lucide icons
- TanStack React Query, Zustand, React Hook Form, and Zod

## Development

```bash
npm install
npm run dev
```

Ensure the FastAPI backend is running (default `http://127.0.0.1:8000`) or configure the backend proxy target in `next.config.ts` / environment variables as needed.

## Verification

```bash
npm run lint
npx tsc --noEmit
node --test tests/*.test.mjs
npm run build
```
