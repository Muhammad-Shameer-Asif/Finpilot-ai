/* Security context.
   Runtime inspection (SDK server-contract): ctx.viewer is one of
   - local: { userId, ownerUserId, isOwner, delegate? }  (authenticated)
   - cloudflare share: { shareId, isOwner, tokenId }     (authenticated share)
   - peer: { museId, name?, role: view|use|edit, isOwner:false }
   There is NO organization/workspace-membership API. FinPilot is therefore a
   SINGLE-WORKSPACE prototype: one workspace per artifact, owner-gated sensitive
   actions, peer role checks, and every record scoped to that workspace + client.
   It must not be presented as production multi-tenancy. */
import type { Ctx } from "@hatch/space-sdk";

export const WORKSPACE_ID = "default";

export type Actor = {
  actorId: string; label: string; isOwner: boolean;
  role: "owner" | "edit" | "use" | "view" | "share" | "agent" | "unauthenticated";
  workspaceId: string;
};

export function actorFromCtx(ctx: Ctx): Actor {
  const v = ctx.viewer;
  if (!v) {
    // No viewer = internal runtime invocation (agent task / scheduler), NOT a human.
    // It gets the restricted internal-agent identity: may execute tools, but can
    // NEVER approve, delete, change rules, or close periods. Missing USER identity
    // therefore never becomes human approval authority.
    return { actorId: "system:agent", label: "FinPilot internal agent", isOwner: false, role: "agent", workspaceId: WORKSPACE_ID };
  }
  if ((v as { authenticated?: boolean }).authenticated === false)
    return { actorId: "unauthenticated", label: "Unauthenticated", isOwner: false, role: "unauthenticated", workspaceId: WORKSPACE_ID };
  if (v.source === "local") {
    return {
      actorId: `user:${v.userId}`, label: v.delegate ? `Owner (via ${v.delegate})` : "Workspace owner",
      isOwner: v.isOwner, role: v.isOwner ? "owner" : "use", workspaceId: WORKSPACE_ID,
    };
  }
  if (v.source === "peer") {
    return { actorId: `peer:${v.museId}`, label: v.name ?? "Invited peer", isOwner: false, role: v.role, workspaceId: WORKSPACE_ID };
  }
  return { actorId: `share:${v.shareId}`, label: "Shared viewer", isOwner: v.isOwner, role: v.isOwner ? "owner" : "share", workspaceId: WORKSPACE_ID };
}

/** Permission matrix (fail-closed):
    owner/edit — mutate + approve sensitive financial operations
    use        — mutate (create/run) but NEVER approve
    view/share — read only
    agent      — internal execution identity; may run tools, NEVER approve its own work
    unauthenticated (missing identity) — nothing; never becomes an authorized agent */
export const PERMISSIONS: Record<Actor["role"], { mutate: boolean; approve: boolean; admin: boolean }> = {
  owner: { mutate: true, approve: true, admin: true },
  edit: { mutate: true, approve: true, admin: false },
  use: { mutate: true, approve: false, admin: false },
  view: { mutate: false, approve: false, admin: false },
  share: { mutate: false, approve: false, admin: false },
  agent: { mutate: true, approve: false, admin: false },
  unauthenticated: { mutate: false, approve: false, admin: false },
};
export function requireAuthenticated(actor: Actor): void {
  if (actor.role === "unauthenticated")
    throw new Error("Forbidden: no authenticated identity. Missing identity is never treated as an authorized agent.");
}
export function requireCanMutate(actor: Actor): void {
  requireAuthenticated(actor);
  if (!PERMISSIONS[actor.role].mutate)
    throw new Error(`Forbidden: role "${actor.role}" is read-only in this workspace.`);
}
/** Sensitive financial decisions: authorized HUMAN owner/editor only.
    The internal agent can never approve, including its own drafts. */
export function requireApprover(actor: Actor): void {
  requireAuthenticated(actor);
  if (!PERMISSIONS[actor.role].approve)
    throw new Error("Forbidden: only an authorized human workspace owner (or editor) can approve, reject, delete data, or change tax rules. Agents cannot approve their own work.");
}
export function requireAdmin(actor: Actor): void {
  requireAuthenticated(actor);
  if (!PERMISSIONS[actor.role].admin)
    throw new Error("Forbidden: this setting is restricted to the workspace owner.");
}
export function requireWorkspace(clientWorkspaceId: string, actor: Actor): void {
  if (clientWorkspaceId !== actor.workspaceId)
    throw new Error("Forbidden: client belongs to a different workspace.");
}
