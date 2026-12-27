---
row: L21
---

A live agent session follows the open project's current storage format. When a project is encrypted while an agent is connected without consent, the session ends before another message passes in either direction, and the next connection asks for consent; an approval card drawn before the change asks too. Revoking a project's agent permission ends every session bound to that project. The migration watch, a closed room or a refused save is enough for that, before any pin or listing says so. A freshness pull that overlaps the move to encrypted storage no longer applies what it fetched, nor stores it when its device write waited meanwhile. The consent dialog now says that the choice is separate from the assistant's access and is revoked in Settings. Regression evidence: `apps/web/src/lib/agent/liveAgentConnections.test.ts`, `apps/web/src/components/agent/LiveAgentConnect.test.tsx`, `test/account-project-refresh.test.ts`.
