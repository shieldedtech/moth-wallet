// SPDX-FileCopyrightText: Copyright (C) Shielded Technologies
// SPDX-License-Identifier: Apache-2.0
//
// Per-handle dApp connections and targeted `onNetworkChange` delivery (MIP-0042).
//
// Each `connect()` creates a distinct `connectionId` bound to the requesting
// origin, document, and active profile. Switching away from a profile captures
// the live documents connected there whose origins remain approved on it,
// permanently invalidates all handles on that profile (even if the user later
// switches back), and notifies each captured document once.

import { browser, type Browser } from 'wxt/browser';
import { isAllowed } from './permissions';

const CONNECTIONS_KEY = 'connector.connections';

export interface DocumentTarget {
  readonly documentKey?: string;
  readonly tabId?: number;
  readonly frameId?: number;
  readonly documentId?: string;
}

export interface ConnectorConnection extends DocumentTarget {
  readonly connectionId: string;
  readonly origin: string;
  readonly profileKey: string;
  readonly networkId: string;
  readonly connectedAt: number;
}

type ConnectionMap = Record<string, ConnectorConnection>;

// Live content-script ports keyed by documentKey so notifications reach open
// documents even in environments without tabs.sendMessage documentId targeting.
const livePorts = new Map<string, Set<Browser.runtime.Port>>();

function sessionStore(): Browser.storage.StorageArea {
  return browser.storage.session as Browser.storage.StorageArea;
}

async function loadConnections(): Promise<ConnectionMap> {
  const stored = await sessionStore().get(CONNECTIONS_KEY);
  const raw = stored[CONNECTIONS_KEY];
  return raw && typeof raw === 'object' ? (raw as ConnectionMap) : {};
}

async function saveConnections(connections: ConnectionMap): Promise<void> {
  await sessionStore().set({ [CONNECTIONS_KEY]: connections });
}

export function registerConnectorPort(documentKey: string | undefined, port: Browser.runtime.Port): void {
  if (!documentKey) return;
  let set = livePorts.get(documentKey);
  if (!set) {
    set = new Set();
    livePorts.set(documentKey, set);
  }
  set.add(port);
  port.onDisconnect.addListener(() => {
    const current = livePorts.get(documentKey);
    if (!current) return;
    current.delete(port);
    if (current.size === 0) {
      livePorts.delete(documentKey);
      void dropConnectionsForDocument(documentKey);
    }
  });
}

async function dropConnectionsForDocument(documentKey: string): Promise<void> {
  const connections = await loadConnections();
  let changed = false;
  const next: ConnectionMap = {};
  for (const [id, conn] of Object.entries(connections)) {
    if (conn.documentKey === documentKey) {
      changed = true;
    } else {
      next[id] = conn;
    }
  }
  if (changed) await saveConnections(next);
}

export async function createConnection(
  origin: string,
  profileKey: string,
  networkId: string,
  target: DocumentTarget = {},
): Promise<ConnectorConnection> {
  const connectionId = crypto.randomUUID();
  const entry: ConnectorConnection = {
    connectionId,
    origin,
    profileKey,
    networkId,
    connectedAt: Date.now(),
    ...(target.documentKey !== undefined ? { documentKey: target.documentKey } : {}),
    ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
    ...(target.frameId !== undefined ? { frameId: target.frameId } : {}),
    ...(target.documentId !== undefined ? { documentId: target.documentId } : {}),
  };
  const connections = await loadConnections();
  await saveConnections({ ...connections, [connectionId]: entry });
  return entry;
}

export async function getConnection(connectionId: string): Promise<ConnectorConnection | null> {
  const connections = await loadConnections();
  return Object.hasOwn(connections, connectionId) ? connections[connectionId]! : null;
}

/**
 * Capture eligible documents connected to `departedProfileKey`, permanently
 * invalidate every handle bound to it, and emit one `networkChange` event per
 * captured document.
 */
export async function invalidateAndNotifyNetworkChange(departedProfileKey: string): Promise<void> {
  const connections = await loadConnections();
  const eligible = new Map<string, DocumentTarget>();
  const remaining: ConnectionMap = {};
  let invalidatedAny = false;

  for (const [id, conn] of Object.entries(connections)) {
    if (conn.profileKey !== departedProfileKey) {
      remaining[id] = conn;
      continue;
    }
    invalidatedAny = true;
    if (await isAllowed(conn.origin, departedProfileKey)) {
      const targetKey =
        conn.documentKey ??
        (conn.tabId !== undefined ? `${conn.tabId}/${conn.frameId ?? 0}/${conn.documentId ?? ''}` : id);
      if (!eligible.has(targetKey)) {
        eligible.set(targetKey, {
          documentKey: conn.documentKey,
          tabId: conn.tabId,
          frameId: conn.frameId,
          documentId: conn.documentId,
        });
      }
    }
  }

  // Invalidate handles BEFORE notifying listeners so any immediate status check
  // inside a listener already observes `disconnected`.
  if (invalidatedAny) {
    await saveConnections(remaining);
  }

  for (const target of eligible.values()) {
    let delivered = false;
    if (target.documentKey) {
      const ports = livePorts.get(target.documentKey);
      if (ports && ports.size > 0) {
        for (const port of ports) {
          try {
            port.postMessage({ __mothEvent: 'networkChange' });
            delivered = true;
            break;
          } catch {
            /* port closed */
          }
        }
      }
    }
    if (!delivered && target.tabId !== undefined && typeof browser.tabs?.sendMessage === 'function') {
      const options = target.documentId
        ? { documentId: target.documentId }
        : target.frameId !== undefined
          ? { frameId: target.frameId }
          : undefined;
      try {
        await browser.tabs.sendMessage(target.tabId, { __mothEvent: 'networkChange' }, options as never);
      } catch {
        /* tab/document closed */
      }
    }
  }
}
