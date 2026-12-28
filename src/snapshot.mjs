// One-shot snapshot of all agents. Used by `status` and by tests.
import { defaultTranslator } from "./i18n.mjs";
import { aggregateRoot, displayStatus, oscAgentState, statusDetail } from "./status.mjs";

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export async function collectSnapshot(api, { now = Date.now(), osc = {}, t = defaultTranslator() } = {}) {
  const agents = await api.listAgents();
  const pendingByAgent = new Map();
  const pendingErrors = new Map();
  await Promise.all(
    agents.map(async (agent) => {
      try {
        pendingByAgent.set(agent.id, await api.getPending(agent.id));
      } catch (error) {
        pendingErrors.set(agent.id, errorMessage(error));
        pendingByAgent.set(agent.id, { prompts: [], approvals: [], browserTakeovers: [] });
      }
    }),
  );

  const entries = [];
  const states = [];
  for (const agent of agents) {
    const pending = pendingByAgent.get(agent.id);
    const pendingError = pendingErrors.get(agent.id) ?? null;
    let display = displayStatus(agent, pending, now);
    let detail = statusDetail(agent, display, pending, now, t);
    let oscState = oscAgentState(agent, pending, { now }, { t });
    // If the pending route failed, trust the status from the list route.
    if (pendingError && agent.status === "needs-person" && display !== "needs-person") {
      display = "needs-person";
      detail = t("status.waitingNoDetail");
      oscState = { state: "blocked", kind: "permission", msg: t("status.waitingForPerson") };
    }
    states.push({ agent, ...oscState });
    entries.push({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      display,
      detail,
      queuedMessages: Number.isFinite(agent.queuedMessages) ? agent.queuedMessages : 0,
      turnStartedAt: agent.turnStartedAt ?? null,
      pending: {
        prompts: pending.prompts.length,
        approvals: pending.approvals.length,
        browserTakeovers: pending.browserTakeovers.length,
      },
      pendingError,
      osc: oscState,
    });
  }

  const counts = { ready: 0, working: 0, queued: 0, "needs-person": 0 };
  for (const entry of entries) counts[entry.display] += 1;
  const oscRoot = aggregateRoot(states, agents.length, osc, t);
  return { agents: entries, counts, oscRoot };
}
