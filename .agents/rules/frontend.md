Scope: frontend/**
- Read frontend/AGENTS.md and the Next.js docs in node_modules/next/dist/docs before using Next APIs.
- Keep search state (query, filters, selection, page) in the URL.
- No secrets or face data in localStorage or sessionStorage. Face crop images use no-store.
- Keyboard access and ARIA labels on every interactive element; respect reduced motion.
- Tests are node tests in frontend/tests. Add one for each state machine or parser you add.
