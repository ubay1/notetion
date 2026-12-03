import { joinRoom, Room } from "trystero";
import { api, Page } from "./api";
import { fromB64, toB64 } from "./crdt";

const APP_ID = "notetion-p2p-v1";

interface ActiveRoom {
  roomId: string;
  room: Room;
  peers: Set<string>;
  sendDoc: (data: Uint8Array, targetPeer?: string) => void;
}

const activeRooms = new Map<string, ActiveRoom>();

export function generateRoomCode(): string {
  const seg = () => crypto.randomUUID().slice(0, 4);
  return `note-${seg()}-${seg()}`;
}

export function getPeerCount(pageId: string): number {
  return activeRooms.get(pageId)?.peers.size ?? 0;
}

export function getPeerIds(pageId: string): string[] {
  return Array.from(activeRooms.get(pageId)?.peers ?? []);
}

export function broadcastPageYdoc(pageId: string, ydocB64: string) {
  const entry = activeRooms.get(pageId);
  if (!entry || !ydocB64 || entry.peers.size === 0) return;
  try {
    entry.sendDoc(fromB64(ydocB64));
  } catch {
    // ignore transient send errors while peers disconnect
  }
}

export function syncActiveRooms(
  pages: Page[],
  onRemoteYdoc: (pageId: string, remoteB64: string) => void,
  onPeersChange: () => void,
) {
  const desired = new Map<string, string>();
  for (const p of pages) {
    if (!p.trashed && p.roomId) desired.set(p.id, p.roomId);
  }

  // Leave rooms no longer shared or trashed
  for (const [pageId, entry] of activeRooms.entries()) {
    if (desired.get(pageId) !== entry.roomId) {
      entry.room.leave();
      activeRooms.delete(pageId);
      onPeersChange();
    }
  }

  // Join newly shared rooms
  for (const [pageId, roomId] of desired.entries()) {
    if (activeRooms.has(pageId)) continue;
    const room = joinRoom({ appId: APP_ID }, roomId);
    const ydocAction = room.makeAction<Uint8Array>("ydoc");
    const peers = new Set<string>();
    const sendDoc = (data: Uint8Array, targetPeer?: string) => {
      void ydocAction.send(data, targetPeer ? { target: targetPeer } : undefined).catch(() => {});
    };

    room.onPeerJoin(async ({ peerId }) => {
      peers.add(peerId);
      onPeersChange();
      const full = await api.getPage(pageId);
      if (full?.ydoc) {
        sendDoc(fromB64(full.ydoc), peerId);
      }
    });

    room.onPeerLeave(({ peerId }) => {
      peers.delete(peerId);
      onPeersChange();
    });

    ydocAction.onMessage((bytes) => {
      if (bytes && bytes.length > 0) {
        onRemoteYdoc(pageId, toB64(bytes));
      }
    });

    activeRooms.set(pageId, { roomId, room, peers, sendDoc });
  }
}

export function leaveAllRooms() {
  for (const entry of activeRooms.values()) entry.room.leave();
  activeRooms.clear();
}
