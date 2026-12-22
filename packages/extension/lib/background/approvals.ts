// Pending dApp approval requests. Per the design, requests surface in the
// side panel when possible; a small popup window is the fallback (e.g. when
// the panel can't be opened without a user gesture). The promise resolves
// when the user decides or the surface closes (= reject).
// Resolver callbacks live in service-worker memory: if the SW dies mid-
// approval the dApp's promise dies with it — accepted MVP limitation, the
// keepalive makes it rare.

import { browser, type Browser } from 'wxt/browser';
import { acquireKeepalive, releaseKeepalive } from './keepalive';
import { recordActivity } from './auto-lock';
import { beginOp, endOp, hasVisiblePanel, hasOpsInFlight, broadcastApproval } from './sync-service';

export interface PendingApproval {
  id: string;
  kind:
    | 'connect'
    | 'addNetwork'
    | 'transfer'
    | 'signData'
    | 'deriveAppSecret'
    | 'shieldedCoins'
    | 'balance'
    | 'cardanoSign';
  origin: string;
  /** kind-specific display data (amounts as strings) */
  payload: unknown;
  createdAt: number;
  /** The page document that raised it (see requesterKey); absent when unknown. */
  requester?: string;
}

export interface ApprovalDecision {
  approved: boolean;
  /** Selected option key when the prompt offered choices (e.g. multi-profile connect). */
  choice?: string;
}

const APPROVAL_PREFIX = 'approval.';

const resolvers = new Map<
  string,
  { resolve: (decision: ApprovalDecision) => void; windowId?: number; requester?: string }
>();
let activeApprovalId: string | null = null;

/** Connector requests each page document has in flight (see trackRequester). */
const requestsInFlight = new Map<string, number>();
/** Documents that went away while a request of theirs was still in flight. */
const goneRequesters = new Set<string>();

function sessionStore(): Browser.storage.StorageArea {
  return browser.storage.session as Browser.storage.StorageArea;
}

export async function getApproval(id: string): Promise<PendingApproval | null> {
  const stored = await sessionStore().get(APPROVAL_PREFIX + id);
  return (stored[APPROVAL_PREFIX + id] as PendingApproval | undefined) ?? null;
}

export async function getPendingApproval(): Promise<PendingApproval | null> {
  return activeApprovalId ? getApproval(activeApprovalId) : null;
}

/** Ask Chrome to open a closed panel while the dApp click's user activation is
 * still live. Call this at connector dispatch entry; even a storage read or
 * tabs.get() can put sidePanel.open() too late. */
export function prepareApprovalPanel(senderTabId?: number): Promise<boolean> {
  // A covered panel still holds its port; only one the user can see may skip the open.
  if (hasVisiblePanel()) return Promise.resolve(true);

  const sidePanel = (browser as any).sidePanel;
  if (senderTabId === undefined || !sidePanel?.open) return Promise.resolve(false);

  try {
    return Promise.resolve(sidePanel.open({ tabId: senderTabId })).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/** Popup fallback for browsers without sidePanel.open() and requests where
 * Chrome no longer considers the call part of a user gesture. */
/** Put an approval on screen. Showing it counts as dApp activity, so the user
 *  gets a full auto-lock window to decide. */
function surfaceApproval(id: string | null): void {
  activeApprovalId = id;
  broadcastApproval(id);
  if (id !== null) void recordActivity(Date.now(), { byUser: false }).catch(() => {});
}

async function openApprovalWindow(id: string): Promise<number | undefined> {
  const approvalWindow = await browser.windows.create({
    type: 'popup',
    width: 400,
    height: 640,
    url: browser.runtime.getURL(`/approval.html?id=${id}`),
  });
  return approvalWindow?.id;
}

export async function requestApprovalDecision(
  kind: PendingApproval['kind'],
  origin: string,
  payload: unknown,
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
): Promise<ApprovalDecision> {
  // The page can go away during the caller's own awaits, before this prompt exists to be dropped.
  if (requester !== undefined && goneRequesters.has(requester)) return { approved: false };

  const id = crypto.randomUUID();
  const approval: PendingApproval = { id, kind, origin, payload, createdAt: Date.now(), requester };

  // Start persistence before using the prepared panel result, and finish it
  // before broadcasting the approval or loading the popup fallback.
  const persistence = sessionStore().set({ [APPROVAL_PREFIX + id]: approval });
  const panelOpened = preparedPanel ?? prepareApprovalPanel(senderTabId);

  acquireKeepalive();
  let windowId: number | undefined;
  try {
    await persistence;
    if (!(await panelOpened)) windowId = await openApprovalWindow(id);

    // Waiting on the user is not work in flight, so auto-lock may lock and reject
    // this approval. Callers hold an op (dispatch does); without one there is none to release.
    const heldOp = hasOpsInFlight();
    // The op resumes inside the resolver: an auto-lock tick sees the open prompt or the resumed op.
    let decided = false;
    const decision = new Promise<ApprovalDecision>((resolve) => {
      resolvers.set(id, {
        resolve: (result) => {
          if (decided) return;
          decided = true;
          if (heldOp) beginOp();
          resolve(result);
        },
        windowId,
        requester,
      });
    });
    // The page may also have gone during the awaits above.
    if (requester !== undefined && goneRequesters.has(requester)) resolveApproval(id, false);
    // A dApp can request several approvals at once (e.g. deriveAppSecret for
    // multiple domains). Surface only when nothing else is mid-decision —
    // preempting would blank the approval the user is looking at and orphan the
    // others. Queued approvals drain FIFO as each resolves (see finally).
    if (activeApprovalId === null && !decided) surfaceApproval(id);
    if (heldOp) endOp();
    return await decision;
  } finally {
    resolvers.delete(id);
    releaseKeepalive();
    void sessionStore().remove(APPROVAL_PREFIX + id);
    if (windowId !== undefined) void browser.windows.remove(windowId).catch(() => {});
    // If the resolved approval was the one on screen, advance to the next
    // queued approval (FIFO by insertion order) rather than clearing — else
    // concurrent approvals would hang unresolved.
    if (activeApprovalId === id) {
      surfaceApproval((resolvers.keys().next().value as string | undefined) ?? null);
    }
  }
}

export async function requestApproval(
  kind: PendingApproval['kind'],
  origin: string,
  payload: unknown,
  senderTabId?: number,
  preparedPanel?: Promise<boolean>,
  requester?: string,
): Promise<boolean> {
  return (await requestApprovalDecision(kind, origin, payload, senderTabId, preparedPanel, requester)).approved;
}

export function resolveApproval(id: string, approved: boolean, choice?: string): void {
  resolvers.get(id)?.resolve({ approved, ...(choice !== undefined ? { choice } : {}) });
}

/** Reject every pending approval — used when auto-lock locks the wallet. */
export function rejectPendingApprovals(): void {
  for (const [, entry] of resolvers) entry.resolve({ approved: false });
}

/** True while a dApp approval is awaiting a decision. The approval surface may
 *  hold no balances port (e.g. the popup window), so the idle/teardown check
 *  consults this to avoid tearing the wallet down under a pending decision. */
export function hasPendingApproval(): boolean {
  return resolvers.size > 0;
}

/**
 * Identity of the page document a connector request came from. Chrome's document
 * id changes on every navigation, so a reloaded page is a new requester; where
 * there is none (Firefox), the tab and frame have to stand in.
 */
export function requesterKey(
  sender: { tab?: { id?: number }; frameId?: number; documentId?: string } | undefined,
): string | undefined {
  const tabId = sender?.tab?.id;
  if (tabId === undefined) return undefined;
  return `${tabId}/${sender?.frameId ?? 0}/${sender?.documentId ?? ''}`;
}

/** Drop every prompt a page document raised: nothing is left to deliver its answer to. */
export function rejectApprovalsFrom(requester: string): void {
  if (requestsInFlight.has(requester)) goneRequesters.add(requester);
  for (const [, entry] of resolvers) {
    if (entry.requester === requester) entry.resolve({ approved: false });
  }
}

/**
 * Count a connector request from a page document until the returned release runs, so
 * a prompt it raises after its page is gone is refused. Only a Chrome document id is
 * tracked: without one (Firefox) a reloaded page reuses the key.
 */
export function trackRequester(requester: string | undefined): () => void {
  if (requester === undefined || requester.endsWith('/')) return () => {};
  requestsInFlight.set(requester, (requestsInFlight.get(requester) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (requestsInFlight.get(requester) ?? 1) - 1;
    if (left > 0) {
      requestsInFlight.set(requester, left);
    } else {
      requestsInFlight.delete(requester);
      goneRequesters.delete(requester);
    }
  };
}

/** A page that calls the connector holds this port for the life of its document;
 *  the port closing (reload, navigation, tab close) is how its prompts are dropped. */
export function watchRequester(port: Browser.runtime.Port): void {
  const requester = requesterKey(port.sender as Parameters<typeof requesterKey>[0]);
  if (requester === undefined) return;
  port.onDisconnect.addListener(() => rejectApprovalsFrom(requester));
}

/** Wire once from the background entrypoint: closing the window = reject. */
export function watchApprovalWindows(): void {
  browser.windows.onRemoved.addListener((windowId) => {
    for (const [, entry] of resolvers) {
      if (entry.windowId === windowId) entry.resolve({ approved: false });
    }
  });
}
