# Changelog

All notable changes to mrx will be documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-24

### Added
- Guided `mrx setup`, in-chat settings and scriptable `mrx config` commands for user-wide, project and custom files.
- Masked key entry and optional native credential storage for Windows, macOS and Linux. Environment lookup and existing inline keys remain available.
- A searchable command palette, role activity, multiline input, scrollback, cancellation, session search and offline configuration checks.

### Fixed
- `mrx ask` honors the configured mode and session IDs can be resumed from the prefix printed by `mrx sessions`.
- Ctrl+O opens the mode picker, avoiding Ctrl+M's collision with Enter.

## Earlier changes

### Changed
- Corrected the npm package identity from `mrx` to `mrx-ai`
- Raised the minimum supported runtime from Node.js 20 to Node.js 22.12

### Added
- Optional evidence handoff lab for testing dated citations across Cascade AI, EviCortex and MRX (`npm run handoff` after the [lab setup](research/handoff/README.md)), with options for one prompt per date and a backdated correction
- Local document handoff lab with Qwen2.5 cache transfer, free-form questions, live attention measurements, evidence checks and a paired benchmark (`npm run documents` from a source checkout)
- Live neural handoff lab with reusable route states, streamed predictions, a map swap test and saved benchmark results (`npm run routes` from a source checkout)
- Local neural handoff research prototype with a streaming console, frozen model pairs, and controlled benchmarks (`npm run latent` from a source checkout)
- Website: full-screen "The Split" landing page — a self-hosted Three.js particle field that re-forms per scroll chapter (prompt beam and prism, role sculptures, relay, providers, config, wordmark) with a boot sequence, pinned roles story, HUD and graceful fallbacks
- Initial project structure
- Three interaction modes: Planner→Executor, Think-then-Answer, Manual
- Six provider integrations via Vercel AI SDK (OpenAI, Anthropic, Google Gemini, Ollama, LM Studio, OpenRouter)
- Tool system: shell execution, file system read/write/list, web fetch
- Interactive TUI with Ink (StatusBar, ChatView, MessageBubble, InputBar)
- One-shot CLI mode with Commander.js (`ask`, `chat`, `sessions`, `check`)
- Optional SQLite session history via `better-sqlite3`
- Role-separated model orchestration (reasoner / executor / tool_caller)
- User config via `mrx.config.yaml` with Zod schema validation
- Unit and integration tests with mock provider (84 tests, ≥80% coverage)
- GitHub Actions CI/CD pipeline (lint, test on Node.js 22.12 and the latest LTS, build)
- Version-gated npm publishing after merges to `main`
