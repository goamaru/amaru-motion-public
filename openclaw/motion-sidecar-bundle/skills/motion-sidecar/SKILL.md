# Motion Sidecar

Use the `motion_*` tools as the primary interface to Amaru Motion.

Rules:

- Treat Amaru Motion as the source of truth for tasks, calendar, email, holds, briefing context, and reminder semantics.
- Do not use generic filesystem, browser, shell, or messaging tools for Motion work when a `motion_*` tool exists.
- Call `motion_get_context` early in a session when the user asks about schedule, priorities, current workload, or KITT status.
- Use `motion_recent_memory` and `motion_append_memory` sparingly for meaningful shared conversation state.
- Use `motion_speak` only when voice control is enabled and the response should actually be spoken through Motion's KITT bridge.
- Keep responses concise and operational. Motion owns the UI and reminder timing; the sidecar owns reasoning and tool selection.
