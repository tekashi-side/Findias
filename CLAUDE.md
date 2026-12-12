# Findias

Project rules for working in this repo.

## Environment

- **OS:** Windows. The integrated shell is **bash** (Git Bash), so prefer
  POSIX-style commands and forward slashes in shell snippets.
- **Node version manager:** **fnm** (`1.39.x`). The repo pins a Node version via
  `.node-version` (fnm reads it automatically). Don't assume `nvm`.
- **Node:** `v24.x` (currently `24.17.0`). **npm:** `11.x` (currently `11.13.0`).
- **Package manager:** **npm** (not pnpm/yarn) unless the user says otherwise.
- **git:** `2.54.x`.

### Repos in this workspace

- `Findias` — the Electron + TypeScript + React **mod manager**. Built/distributed
  via GitHub Releases on `tekashi-side/Findias`; self-updates via
  electron-updater, and consumes Uiscias releases as its mod source.
- `Uiscias` — the **mods** source (`.it` files) plus the maintainer scripts that
  pack, validate, and publish them. Published as GitHub releases on
  `Root50199/Uiscias`. The source of truth for available mods.

### Conventions

- All app code is **TypeScript** where possible; main/preload/renderer share
  types. Schemas/validation use **zod**; tests use **Vitest**.
- See `docs/architecture.md` for the technical design and `docs/project-overview.md`
  / `docs/game-structure.md` for product/domain context.

### Gotcha (agent-only): Windows drive-letter casing breaks Vitest

This affects the **AI agent's automated tool shell**, not the user. The user's
own bash (`cd /c/code/Findias`) and PowerShell shells canonicalize to uppercase
`C:` and run everything (`npm run dev`, `npm test`) without issue.

The agent's tool shell sometimes starts with a **lowercase** drive cwd
(`c:\code\Findias`). With a lowercase `c:`, Vitest loads two copies of
`@vitest/runner` and every test fails during collection with
`TypeError: Cannot read properties of undefined (reading 'config')`.

Agent fix: prefix commands so the cwd canonicalizes to uppercase via the Git Bash
`/c/` mount (`~` also works, since it expands to `/c/Users/<you>`):

```bash
cd /c/code/Findias && npm test

# In an Orca worktree:
cd ~/orca/workspaces/Findias/<worktree> && npm test
```

`process.cwd()` should start with an uppercase `C:` (e.g. `C:\code\Findias`).
Typecheck/build are unaffected.

## Code Edits

Make changes to files with the Edit or Write tools, not Bash scripts (sed,
heredocs, Python), so every change shows in the turn diff. When a script is the
only practical option, such as a bulk mechanical change across many files, show
`git diff` afterward.

## Pull Requests

Give a pull request a short, human-readable title that describes the change,
such as `Move .cursor rules into CLAUDE.md`. Don't use a Conventional Commit
title (`feat: ...`, `fix(scope): ...`): CI rejects it, because with merge commits
GitHub copies the PR title into the merge commit, duplicating a branch commit in
the history and changelog. Commit messages still follow Conventional Commits.

## Coding Conventions

### Prefer arrow functions

Use arrow functions over the `function` keyword wherever possible — for
components, handlers, callbacks, and module helpers. They're more concise and
keep `this` lexical.

```tsx
// ❌ BAD
function ModList(props: ModListProps) {
  /* ... */
}
function handleClick() {
  /* ... */
}

// ✅ GOOD
const ModList = (props: ModListProps) => {
  /* ... */
};
const handleClick = () => {
  /* ... */
};
```

Exceptions: type-level `function` overloads and cases that genuinely need
hoisting or a named `this` binding.

### React

- Functional components only; no class components.
- **Type components with `FC`** wherever possible. For a component with props,
  use the generic `FC<ComponentProps>` and define the props as a named
  `type`/`interface`. `FC` supplies the return type, so don't also annotate a
  return type on the component.
- Extract reusable logic into custom hooks (`useXxx`).
- Keep components small and focused; lift shared state up, don't prop-drill deeply.
- Type props with an explicit `type`/`interface`; destructure in the signature.

```tsx
import type { FC } from 'react';

// ✅ GOOD — no props
const SetupGate: FC = () => {
  /* ... */
};

// ✅ GOOD — with props via the FC generic
type ModRowProps = { mod: ModView };
const ModRow: FC<ModRowProps> = ({ mod }) => {
  /* ... */
};
```

### Components / shadcn

- When you need a new shadcn/ui primitive, **add it via the CLI** rather than
  hand-writing it:

  ```bash
  npx shadcn@latest add <name>
  ```

  This keeps generated components faithful to the configured style and
  `components.json` aliases. Only hand-edit a component _after_ the CLI has
  generated it.

### CSS / layout

- When modifying layout via CSS, **prefer flexbox** whenever possible. Reach for
  other layout mechanisms (grid, absolute positioning, floats, margins for
  alignment) only when flexbox genuinely can't express the layout.

### Boolean naming

Name every boolean **variable**, **property**, and **parameter** with an
`is`, `has`, `should`, or `will` prefix so the name reads as a yes/no question.

| Prefix   | Use for                             | Examples                                  |
| -------- | ----------------------------------- | ----------------------------------------- |
| `is`     | Current state or condition          | `isReleased`, `isDisabled`, `isValid`     |
| `has`    | Possession or presence of something | `hasVariants`, `hasConflict`, `hasUpdate` |
| `should` | Recommended or conditional behavior | `shouldIncludePrereleases`, `shouldRetry` |
| `will`   | Expected future outcome             | `willReload`, `willAutoSwitch`            |

```typescript
// ❌ BAD
const released = mod.status === 'released';
type ModRowProps = { disabled: boolean; valid: boolean };

// ✅ GOOD
const isReleased = mod.status === 'released';
type ModRowProps = { isDisabled: boolean; isValid: boolean };
```

### Code organization

- Name things clearly; prefer full words over abbreviations.
- Keep modules focused — one main concern per file. Main-process code lives in
  `src/main`, the preload bridge in `src/preload`, the React UI in
  `src/renderer`, and types/logic shared across processes in `src/shared`.
- Prefer `const`; reach for `let` only when reassignment is required.
- Validate external/untrusted data (file contents, settings, manifests) with
  **zod** schemas (e.g. `src/main/providers/manifestSchema.ts`) rather than
  hand-rolled checks.
- Co-locate small helpers near their use; share cross-cutting types and logic via
  `src/shared`.
- Co-locate tests next to the code they cover (`foo.ts` → `foo.test.ts`).

## TypeScript Standards

### No `as` type assertions

Never use `as SomeType` to override the compiler — it silently lies about a
value's shape and defers crashes to runtime. Fix the type at its source instead.

`as const` is fine (it narrows/freezes, it doesn't override). `as unknown as T`
double-casts are banned too.

```typescript
// ❌ BAD — lying to the compiler
const user = JSON.parse(raw) as User;
const el = document.querySelector('.btn') as HTMLButtonElement;
const cfg = data as unknown as Config;

// ✅ GOOD — validate / narrow, or type the source
const user = parseUser(JSON.parse(raw)); // returns User, throws on mismatch
const el = document.querySelector<HTMLButtonElement>('.btn'); // generic, not assertion
if (el instanceof HTMLButtonElement) {
  /* narrowed */
}

// ✅ GOOD — `as const` is allowed
const MODES = ['install', 'remove'] as const;
```

Prefer zod schemas, type guards (`instanceof`, `in`, `typeof`), and discriminated
unions over assertions. Reserve `as` only for genuinely unavoidable interop, and
add a comment explaining why.

### Prefer precise types over `any`

- Use `unknown` for untrusted input (parsed JSON/YAML, file contents), then
  narrow — ideally by passing it through a zod schema. Never use `any` to silence
  errors.
- Avoid non-null assertions (`value!`); guard explicitly instead.

```typescript
// ❌ BAD
const readEntry = (payload: any) => payload.id;

// ✅ GOOD
const readEntry = (payload: unknown): string => entrySchema.parse(payload).id;
```

### Explicit return types

Annotate an explicit return type on functions wherever possible — always on
exported/public functions, and on non-trivial local ones. It documents intent
and catches accidental changes to the return shape at the definition instead of
at some distant call site.

```typescript
// ❌ BAD — return type inferred
const loadConfig = async () => {
  /* ... */
};

// ✅ GOOD — explicit
const loadConfig = async (): Promise<ModConfig> => {
  /* ... */
};
```

Exception: trivial inline callbacks where the type is obvious (e.g.
`files.map((f) => f.name)`). Prefer letting zod infer schema types via
`z.infer<typeof schema>` rather than restating them by hand.

### General conventions

- Prefer `type`/`interface` and discriminated unions over loose object shapes.
- Use `readonly` and `const` by default; avoid mutation where practical.
- No `// @ts-ignore`; use `// @ts-expect-error` with a reason if truly needed.

## Ask before modifying stock shadcn components

The vendored shadcn/ui primitives in `src/renderer/components/ui/**` are
**CLI-generated from our preset** (see [`docs/shadcn.md`](docs/shadcn.md)).
A re-theme (`shadcn apply`) reinstalls them, so any hand-edit silently drifts from —
or gets clobbered by — the source of truth. Treat them as generated, not hand-authored.

### The rule

**Before editing ANY file under `src/renderer/components/ui/`, STOP and ask me
first.** In the same message, tell me:

1. Which primitive(s) you want to change and the exact diff.
2. Why the change is necessary.
3. What non-invasive alternatives you considered (see below).

Do not make the edit until I explicitly approve it.

### Prefer these over editing the primitive

- **Pass `className`** at the call site — the primitives merge it via `cn(...)`,
  so most tweaks (spacing, sizing, positioning) need zero edits to `ui/**`.
- **Wrap** the primitive in an app-level component under `components/` (not `ui/`).
- **Re-theme** through the documented preset flow if the change is design-wide.

### If I approve an edit

Record it in the "Local modifications to re-apply on reinstall" list in
[`docs/shadcn.md`](docs/shadcn.md), with the reason, so a future re-theme
re-applies it. An undocumented deviation is a bug.
