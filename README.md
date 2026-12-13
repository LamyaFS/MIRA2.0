# MIRA

**MIRA** is a physiotherapy monitoring system developed as a university capstone project. It connects patients and therapists through a mobile app and a robot-mounted kiosk, sharing a single secure Supabase backend, to support monitoring of rehabilitation exercises.

> MIRA is a research/educational prototype. It is **not** a certified medical device and is **not** claimed to be compliant with any healthcare or data-protection regulation.

## Current Status

**Phase 0 — Project Foundation**

This phase sets up the repository structure, security and privacy guidelines, and architecture documentation. No application code, dependencies, database schema, authentication, or AI components exist yet.

## Planned Components

| Component   | Description                                                                 |
|-------------|-----------------------------------------------------------------------------|
| `mobile/`   | Expo React Native (TypeScript) app for patients and therapists              |
| `kiosk/`    | React (TypeScript) web app displayed on the MIRA robot screen               |
| `supabase/` | Database migrations, Row Level Security policies, synthetic seed data, tests |
| `shared/`   | Shared TypeScript types and constants used by `mobile` and `kiosk`          |
| AI / ROS2   | Pose estimation and robot integration (later phase)                         |

## Repository Structure

```
MIRA/
├── mobile/              # Expo React Native TypeScript app (planned)
├── kiosk/               # React TypeScript kiosk web app (planned)
├── supabase/
│   ├── migrations/      # SQL migrations and RLS policies (planned)
│   └── tests/           # Database / RLS policy tests (planned)
├── shared/
│   ├── types/           # Shared TypeScript types (planned)
│   └── constants/       # Shared constants (planned)
├── docs/
│   ├── architecture.md  # High-level system architecture
│   ├── security.md      # Security principles and requirements
│   └── privacy.md       # Privacy and data-handling principles
├── .env.example         # Environment variable placeholders (no real values)
├── .gitignore
└── README.md
```

## Security-First Development

MIRA handles rehabilitation and health-related information, so security is a design requirement from day one, not an afterthought:

- All patient data access will be protected by **Supabase Row Level Security (RLS)**.
- Patients may access **only their own** records; therapists may access **only patients explicitly assigned to them**.
- Client applications (mobile and kiosk) use only the Supabase **publishable key**. A Supabase **secret key** is used only by trusted backend components, if one is ever required.
- **No secret key or service-role access may ever appear in the Expo or Vite clients.**
- `anon` and `service_role` are **legacy** Supabase key types. New MIRA client code uses publishable keys; new trusted backend code uses secret keys.
- Raw camera/video recordings are **not stored by default**.
- Only the **minimum necessary** health-related data is collected.

See [docs/security.md](docs/security.md), [docs/privacy.md](docs/privacy.md), and [docs/architecture.md](docs/architecture.md).

## Development Rules

1. **No real patient data may ever be committed to Git.** Use synthetic/demo data only during development.
2. **No real credentials may ever be committed to Git.** Copy `.env.example` to `.env` (git-ignored) for local values.
3. Never store passwords manually — authentication is delegated to Supabase Auth.
4. Every new table containing user or patient data must have RLS enabled, with policies and tests, before it is used.
5. Do not log personal or health information.
