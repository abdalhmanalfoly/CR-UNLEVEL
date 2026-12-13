/**
 * server/index.ts — Socket.IO multiplayer server for SANDLINE.
 * Authoritative room/team/match/combat system.
 */

import { createServer } from "node:http";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Server as IOServer, Socket } from "socket.io";
import type {
  TeamId, WeaponId, RoundState,
  C2SCreateRoom, C2SJoinRoom,
  C2SRejoinRoom, C2SLeaveRoom, C2SSetReady, C2SSetTeam,
  C2SStartMatch, C2SPlayerInput, C2SPurchase, C2SChat,
  S2CRoomCreated, S2CRoomJoined, S2CError, S2CPlayerList, S2CPlayerJoined,
  S2CPlayerLeft, S2CPlayerUpdated, S2CHostChanged, S2CRoomClosed,
  S2CRoomList, S2CMatchStart, S2CRoundState, S2CPlayerSpawned,
  S2CPlayerDied, S2CPlayerRespawned, S2CShootValidated, S2CReloaded,
  S2CWeaponSwitched, S2CScoreUpdate, S2CMatchOver, S2CConnectionStatus,
  S2CPlayerInfo, S2CRoomInfo,
} from "../src/shared/types";
import { MAX_CHAT_LENGTH, NET_TICK_RATE } from "../src/shared/types";
import { applyDamage } from "../src/game/systems/damage";
import { GAME, WEAPONS, EQUIPMENT, ATTACKER_SPAWNS, DEFENDER_SPAWNS, MAP_BLOCKS } from "../src/game/config";
import { moveDirection, moveCircleAgainstBoxes } from "../src/shared/movement";
import { triggerFires } from "../src/shared/firing";
import { rayBlockDistance, rayPlayerHit } from "../src/shared/hitscan";

const PORT = Number(process.env.PORT || 3001);
const MAX_ROOMS = 100;
const ROOM_CODE_LENGTH = 6;
const TICK_RATE = NET_TICK_RATE;
const SERVER_MOVE_SPEED = 5.4;
const MAX_POSITION_DELTA = 10;
/** Longest gap between two inputs that still counts as continuous movement (idle players resume normally). */
const MAX_INPUT_DT = 0.1;
/** Reads a non-negative number from the environment (lets tests shorten the round timers). */
function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}
const RESPAWN_DELAY = envNumber("SANDLINE_RESPAWN_MS", 3000);
const BUY_TIME = envNumber("SANDLINE_BUY_SECONDS", GAME.BUY_SECONDS);
const FREEZE_TIME = envNumber("SANDLINE_FREEZE_SECONDS", GAME.FREEZE_SECONDS);
const ROUND_TIME = envNumber("SANDLINE_ROUND_SECONDS", GAME.ROUND_SECONDS);
const ROUND_END_DELAY = envNumber("SANDLINE_ROUND_END_SECONDS", 5);
const MAX_ROUNDS = GAME.MAX_ROUNDS;
const START_CREDITS = envNumber("SANDLINE_START_CREDITS", GAME.START_CREDITS);
const MAX_ARMOR = 100;
/** A room nobody has touched for this long is evicted, whatever its status. */
const ROOM_IDLE_TTL_MS = envNumber("SANDLINE_ROOM_IDLE_TTL_MS", 30 * 60 * 1000);
/** A room whose players are all disconnected is evicted after this grace period. */
const EMPTY_ROOM_GRACE_MS = 10000;
/** Pending "delete this room if it stays empty" timers, cancelled on join and on shutdown. */
const emptyRoomTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelEmptyRoomTimer(roomCode: string): void {
  const timer = emptyRoomTimers.get(roomCode);
  if (timer) clearTimeout(timer);
  emptyRoomTimers.delete(roomCode);
}

function scheduleEmptyRoomDelete(roomCode: string): void {
  cancelEmptyRoomTimer(roomCode);
  const timer = setTimeout(() => {
    emptyRoomTimers.delete(roomCode);
    const r = rooms.get(roomCode);
    if (r && connectedPlayers(r).length === 0) {
      rooms.delete(roomCode);
      broadcastRoomList();
    }
  }, EMPTY_ROOM_GRACE_MS);
  timer.unref(); // never keep the process alive just to tidy an empty room
  emptyRoomTimers.set(roomCode, timer);
}
/** How long a player who dropped mid-match keeps their entry before it is removed. */
const DISCONNECTED_PLAYER_TTL_MS = envNumber("SANDLINE_DISCONNECTED_TTL_MS", 60000);
/** First team to win a majority of MAX_ROUNDS takes the match (2 of 3). */
const WIN_SCORE = Math.floor(MAX_ROUNDS / 2) + 1;

const MAX_NAME_LENGTH = 32;
const MIN_ROOM_PLAYERS = 2;
const MAX_ROOM_PLAYERS = 10;
/** Messages a socket may send per second on average (the client sends ~60 inputs/s), and its burst. */
const RATE_LIMIT_PER_SECOND = 120;
const RATE_LIMIT_BURST = 180;

/**
 * Browsers may only connect from the game's own origins. CLIENT_ORIGIN can list several,
 * comma-separated; by default only the local Vite dev server is allowed. Never "*" with credentials.
 */
const ALLOWED_ORIGINS = (process.env.CLIENT_ORIGIN || "http://localhost:3000,http://127.0.0.1:3000")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Plain HTTP: a health check for load balancers and orchestrators. Socket.IO handles its own path first.
const httpServer = createServer((req, res) => {
  if (req.method === "GET" && (req.url === "/healthz" || req.url?.startsWith("/healthz?"))) {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size, uptimeSeconds: Math.round(process.uptime()) }));
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});
const io = new IOServer(httpServer, {
  cors: {
    origin: ALLOWED_ORIGINS,
    methods: ["GET", "POST"],
    credentials: false,
  },
  // Game messages are tiny; refuse megabyte payloads outright.
  maxHttpBufferSize: 16 * 1024,
  pingTimeout: 5000,
  pingInterval: 2500,
});

/** Trimmed string of at most MAX_NAME_LENGTH characters, or the fallback when not a usable string. */
function cleanName(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_NAME_LENGTH);
  return trimmed || fallback;
}

function isTeamId(value: unknown): value is TeamId {
  return value === "attackers" || value === "defenders";
}

interface RoomPlayer {
  id: string;
  name: string;
  team: TeamId;
  ready: boolean;
  alive: boolean;
  health: number;
  armor: number;
  position: { x: number; y: number; z: number };
  rotation: number;
  weapon: WeaponId;
  ammo: number;
  reserve: number;
  credits: number;
  kills: number;
  deaths: number;
  lastInputTime: number;
  lastPosition: { x: number; y: number; z: number };
  disconnectedAt: number | null;
  /** Secret handed to this player's client so a reconnecting socket can take the seat back. */
  reconnectToken: string;
  deathTime: number | null;
  _lastShotTime?: number;
  /** When the reload in progress finishes (ms since epoch), or null when not reloading. */
  reloadEndsAt: number | null;
  /** Whether the trigger was down in the previous input, for the semi-automatic rule. */
  fireHeld: boolean;
  /** Position or rotation changed since the last snapshot. */
  transformDirty?: boolean;
  /** Weapons this player has bought (or starts with) this life. */
  owned: Set<WeaponId>;
  /** Saved magazine/reserve for every owned weapon that is not currently in hand. */
  weaponAmmo: Partial<Record<WeaponId, { ammo: number; reserve: number }>>;
}

/** True only for real keys of WEAPONS — never "toString", "__proto__" or other prototype names. */
function isWeaponId(value: unknown): value is WeaponId {
  return typeof value === "string" && Object.hasOwn(WEAPONS, value);
}

/** Gives a player the default loadout: pistol + knife, full ammo, pistol in hand. */
function resetLoadout(p: RoomPlayer): void {
  p.owned = new Set<WeaponId>(["pistol", "knife"]);
  p.weaponAmmo = {};
  p.weapon = "pistol";
  p.ammo = WEAPONS.pistol.magazine;
  p.reserve = WEAPONS.pistol.reserve;
}

/** Refills every owned weapon (used at the start of a round). */
function refillAmmo(p: RoomPlayer): void {
  p.weaponAmmo = {};
  p.ammo = WEAPONS[p.weapon].magazine;
  p.reserve = WEAPONS[p.weapon].reserve;
}

/** Puts an owned weapon in hand, keeping each weapon's remaining ammo. */
function equipWeapon(p: RoomPlayer, id: WeaponId): boolean {
  if (!p.owned.has(id)) return false;
  if (id === p.weapon) return true;
  p.reloadEndsAt = null; // switching cancels a reload; nothing is refilled
  p.weaponAmmo[p.weapon] = { ammo: p.ammo, reserve: p.reserve };
  const saved = p.weaponAmmo[id];
  p.weapon = id;
  p.ammo = saved ? saved.ammo : WEAPONS[id].magazine;
  p.reserve = saved ? saved.reserve : WEAPONS[id].reserve;
  delete p.weaponAmmo[id];
  return true;
}

interface Room {
  roomCode: string;
  roomName: string;
  hostId: string;
  players: Map<string, RoomPlayer>;
  maxPlayers: number;
  status: "waiting" | "starting" | "in_progress" | "finished";
  createdAt: number;
  lastActivity: number;
  roundState: RoundState;
  round: number;
  roundTimer: number;
  teamScores: { attackers: number; defenders: number };
  roundEnded: boolean;
  respawnIndex: number;
}

const rooms = new Map<string, Room>();
const socketToRoom = new Map<string, string>();
const socketToPlayerId = new Map<string, string>();

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += chars.charAt(randomInt(chars.length)); // unguessable invite codes
  }
  return code;
}

function newReconnectToken(): string {
  return randomBytes(24).toString("base64url");
}

function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

function createPlayerInfo(p: RoomPlayer): S2CPlayerInfo {
  return {
    id: p.id,
    name: p.name,
    team: p.team,
    ready: p.ready,
    alive: p.alive,
    health: p.health,
    armor: p.armor,
    weapon: p.weapon,
    position: p.position,
    rotation: p.rotation,
  };
}

function createRoomInfo(r: Room): S2CRoomInfo {
  return {
    roomCode: r.roomCode,
    roomName: r.roomName,
    playerCount: r.players.size,
    maxPlayers: r.maxPlayers,
    status: r.status,
    hostId: r.hostId,
  };
}

/** Players whose socket is still connected (disconnected ones may only be waiting to be swept). */
function connectedPlayers(r: Room): RoomPlayer[] {
  return Array.from(r.players.values()).filter((p) => !p.disconnectedAt);
}

/** Hands the host role to another connected player when the host leaves, in any room state. */
function migrateHost(r: Room, leavingId: string): void {
  if (r.hostId !== leavingId) return;
  const next = connectedPlayers(r).find((p) => p.id !== leavingId);
  if (!next) return;
  r.hostId = next.id;
  broadcastToRoom(r.roomCode, { type: "host_changed", newHostId: next.id } as any);
}

/** Ends a live round when one side has nobody left standing. */
function checkElimination(r: Room): void {
  if (r.status !== "in_progress" || r.roundState !== "active") return;
  const alive = (team: TeamId) => Array.from(r.players.values()).some((p) => p.team === team && p.alive);
  const attackersAlive = alive("attackers");
  const defendersAlive = alive("defenders");
  if (!attackersAlive || !defendersAlive) endRound(r, attackersAlive ? "attackers" : "defenders");
}

function getTeamCounts(r: Room): { attackers: number; defenders: number } {
  let attackers = 0, defenders = 0;
  for (const p of r.players.values()) {
    if (p.disconnectedAt) continue; // ghosts don't take a team slot
    if (p.team === "attackers") attackers++;
    else defenders++;
  }
  return { attackers, defenders };
}

function oppositeTeam(t: TeamId): TeamId {
  return t === "attackers" ? "defenders" : "attackers";
}

function assignTeam(r: Room, preferTeam?: TeamId): TeamId {
  const counts = getTeamCounts(r);
  if (preferTeam && counts[preferTeam] <= counts[oppositeTeam(preferTeam)]) {
    return preferTeam;
  }
  return counts.attackers <= counts.defenders ? "attackers" : "defenders";
}

function broadcastToRoom(roomCode: string, message: object): void {
  io.to(roomCode).emit("message", message);
}

function sendToSocket(socketId: string, message: object): void {
  io.to(socketId).emit("message", message);
}

function broadcastRoomList(): void {
  // Public summary only: room codes are invites and must not leak to every connected socket.
  const roomsList = Array.from(rooms.values()).map((r) => {
    const { roomCode: _code, hostId: _host, ...publicInfo } = createRoomInfo(r);
    return publicInfo;
  });
  io.emit("message", { type: "room_list", rooms: roomsList } as any);
}

function updateRoomPlayers(room: Room): void {
  const players = connectedPlayers(room).map(createPlayerInfo);
  broadcastToRoom(room.roomCode, { type: "player_list", players } as any);
}

function startMatch(room: Room): void {
  if (room.status !== "waiting") return;
  room.status = "in_progress";
  room.roundState = "buy";
  room.round = 1;
  room.roundTimer = BUY_TIME;
  room.teamScores = { attackers: 0, defenders: 0 };
  room.roundEnded = false;

  const attackerSpawns = [[-17, -13], [-10, -13], [-2, -14]];
  const defenderSpawns = [[16, -12], [18, 0], [-17, -1]];
  let aIdx = 0, dIdx = 0;
  for (const p of room.players.values()) {
    const spawns = p.team === "attackers" ? attackerSpawns : defenderSpawns;
    const idx = p.team === "attackers" ? aIdx++ : dIdx++;
    const pos = spawns[idx % spawns.length];
    p.position = { x: pos[0], y: 0, z: pos[1] };
    p.lastPosition = { ...p.position };
    p.health = 100;
    p.armor = 0;
    p.alive = true;
    resetLoadout(p);
    p.ready = false;
    p.credits = START_CREDITS;
    p.kills = 0;
    p.deaths = 0;
    delete (p as any)._lastShotTime;
    p.deathTime = null;
  }

  broadcastToRoom(room.roomCode, {
    type: "match_start",
    roundState: room.roundState,
    round: room.round,
    roundTimeLeft: room.roundTimer,
    teamScores: room.teamScores,
    players: Array.from(room.players.values()).map(createPlayerInfo),
  } as any);
}

// ===== Round lifecycle =====

function broadcastRoundState(room: Room): void {
  broadcastToRoom(room.roomCode, {
    type: "round_state",
    state: room.roundState,
    round: room.round,
    roundTimeLeft: room.roundTimer,
    teamScores: room.teamScores,
  } as any);
}

/** Most credits a player can hold, matching the client economy (systems/economy.ts). */
const MAX_CREDITS = 16000;

function addCredits(p: RoomPlayer, amount: number): void {
  p.credits = Math.min(MAX_CREDITS, Math.max(0, p.credits + amount));
}

function broadcastScore(room: Room, p: RoomPlayer): void {
  broadcastToRoom(room.roomCode, {
    type: "score_update",
    playerId: p.id,
    kills: p.kills,
    deaths: p.deaths,
    credits: p.credits,
  } as any);
}

/** Ends the current round exactly once and schedules the move to the next round. */
function endRound(room: Room, winner: TeamId): void {
  if (room.roundEnded || room.status !== "in_progress") return;
  room.roundEnded = true;
  room.teamScores[winner]++;
  room.roundState = "ending";
  room.roundTimer = ROUND_END_DELAY;
  // Round income, like the single-player economy: the winners earn more than the losers.
  for (const p of room.players.values()) {
    if (p.disconnectedAt) continue;
    addCredits(p, p.team === winner ? GAME.WIN_REWARD : GAME.LOSS_REWARD);
    broadcastScore(room, p);
  }
  broadcastRoundState(room);
}

/** Puts every connected player back at a team spawn for a new round. */
function spawnPlayersForRound(room: Room): void {
  let aIdx = 0, dIdx = 0;
  for (const p of room.players.values()) {
    if (p.disconnectedAt) continue;
    const spawns = p.team === "attackers" ? ATTACKER_SPAWNS : DEFENDER_SPAWNS;
    const idx = p.team === "attackers" ? aIdx++ : dIdx++;
    const pos = spawns[idx % spawns.length];
    const survived = p.alive;
    p.position = { x: pos[0], y: 0, z: pos[1] };
    p.lastPosition = { ...p.position };
    p.rotation = 0;
    p.health = 100;
    p.alive = true;
    p.deathTime = null;
    p.reloadEndsAt = null;
    p.fireHeld = false;
    if (!survived) {
      // Players who died lose their purchases, like in round-based shooters.
      p.armor = 0;
      resetLoadout(p);
    } else {
      refillAmmo(p);
    }
    broadcastToRoom(room.roomCode, {
      type: "player_spawned",
      playerId: p.id,
      position: p.position,
      team: p.team,
      health: p.health,
      armor: p.armor,
      weapon: p.weapon,
    } as any);
  }
}

function startNextRound(room: Room): void {
  room.round++;
  room.roundState = "buy";
  room.roundTimer = BUY_TIME;
  room.roundEnded = false;
  spawnPlayersForRound(room);
  broadcastRoundState(room);
}

function finishMatch(room: Room): void {
  if (room.status === "finished") return;
  room.status = "finished";
  room.roundState = "matchOver";
  room.roundTimer = 0;
  const { attackers, defenders } = room.teamScores;
  const winner: TeamId | null = attackers > defenders ? "attackers" : defenders > attackers ? "defenders" : null;
  broadcastRoundState(room);
  broadcastToRoom(room.roomCode, { type: "match_over", winner, teamScores: { ...room.teamScores } } as any);
  broadcastRoomList();
}

/** Advances one room's round state machine by dt seconds (called from the tick loop). */
function tickRound(room: Room, dt: number): void {
  room.roundTimer = Math.max(0, room.roundTimer - dt);
  if (room.roundTimer > 0) return;
  switch (room.roundState) {
    case "buy":
      room.roundState = "freeze";
      room.roundTimer = FREEZE_TIME;
      broadcastRoundState(room);
      break;
    case "freeze":
      room.roundState = "active";
      room.roundTimer = ROUND_TIME;
      broadcastRoundState(room);
      break;
    case "active":
      // Nobody was eliminated before the clock ran out: defenders hold.
      endRound(room, "defenders");
      break;
    case "ending": {
      const { attackers, defenders } = room.teamScores;
      if (attackers >= WIN_SCORE || defenders >= WIN_SCORE || room.round >= MAX_ROUNDS) finishMatch(room);
      else startNextRound(room);
      break;
    }
  }
}

// ===== Socket handlers =====

io.on("connection", (socket: Socket) => {
  console.log(`[server] client connected: ${socket.id}`);

  socket.emit("message", { type: "connection_status", connected: true, reconnecting: false } as any);

  // Token bucket: refill RATE_LIMIT_PER_SECOND tokens a second, up to RATE_LIMIT_BURST.
  let tokens = RATE_LIMIT_BURST;
  let lastRefill = Date.now();
  let warned = false;

  socket.on("message", (msg: unknown) => {
    const nowMs = Date.now();
    tokens = Math.min(RATE_LIMIT_BURST, tokens + ((nowMs - lastRefill) / 1000) * RATE_LIMIT_PER_SECOND);
    lastRefill = nowMs;
    if (tokens < 1) {
      if (!warned) sendToSocket(socket.id, { type: "error", message: "Too many messages" } as any);
      warned = true;
      return;
    }
    tokens -= 1;
    warned = false;

    // Reject anything that is not a plain object with a string `type` before touching it.
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof (msg as { type?: unknown }).type !== "string") {
      sendToSocket(socket.id, { type: "error", message: "Invalid message" } as any);
      return;
    }
    const message = msg as { type: string; [key: string]: unknown };
    try {
      switch (message.type) {
        case "create_room": handleCreateRoom(socket, message as unknown as C2SCreateRoom); break;
        case "join_room": handleJoinRoom(socket, message as unknown as C2SJoinRoom); break;
        case "rejoin_room": handleRejoinRoom(socket, message as unknown as C2SRejoinRoom); break;
        case "leave_room": handleLeaveRoom(socket); break;
        case "set_ready": handleSetReady(socket, message as unknown as C2SSetReady); break;
        case "set_team": handleSetTeam(socket, message as unknown as C2SSetTeam); break;
        case "start_match": handleStartMatch(socket); break;
        case "player_input": handlePlayerInput(socket, message as unknown as C2SPlayerInput); break;
        case "purchase": handlePurchase(socket, message as unknown as C2SPurchase); break;
        case "chat": handleChat(socket, message as unknown as C2SChat); break;
        default:
          sendToSocket(socket.id, { type: "error", message: "Unknown message type" } as any);
      }
    } catch (err) {
      console.error(`[server] handler for "${message.type}" failed:`, err);
      sendToSocket(socket.id, { type: "error", message: "Invalid message" } as any);
    }
  });

  socket.on("disconnect", () => {
    const roomCode = socketToRoom.get(socket.id);
    if (roomCode) {
      const room = rooms.get(roomCode);
      const playerId = socketToPlayerId.get(socket.id);
      if (room && playerId) {
        const p = room.players.get(playerId);
        if (p && room.status === "waiting") {
          // Nothing to come back to in a lobby: free the slot at once.
          room.players.delete(playerId);
        } else if (p) {
          // Mid-match the entry stays briefly (sweepRooms drops it after DISCONNECTED_PLAYER_TTL_MS),
          // but it no longer counts for capacity, teams or the host role.
          p.disconnectedAt = Date.now();
          p.alive = false;
        }
        broadcastToRoom(room.roomCode, { type: "player_left", playerId } as any);
        migrateHost(room, playerId);
        checkElimination(room);

        if (connectedPlayers(room).length === 0) {
          scheduleEmptyRoomDelete(roomCode);
        } else {
          updateRoomPlayers(room);
        }
        broadcastRoomList();
      }
      socketToPlayerId.delete(socket.id);
      socketToRoom.delete(socket.id);
    }
    console.log(`[server] client disconnected: ${socket.id}`);
  });
});

// ===== Room handlers =====

function handleCreateRoom(socket: Socket, data: C2SCreateRoom): void {
  const existingRoom = socketToRoom.get(socket.id);
  if (existingRoom) {
    sendToSocket(socket.id, { type: "error", message: "Already in a room" } as any);
    return;
  }

  if (rooms.size >= MAX_ROOMS) {
    sendToSocket(socket.id, { type: "error", message: "Server at room capacity" } as any);
    return;
  }

  const maxPlayers = data.maxPlayers ?? MAX_ROOM_PLAYERS;
  if (!Number.isInteger(maxPlayers) || maxPlayers < MIN_ROOM_PLAYERS || maxPlayers > MAX_ROOM_PLAYERS) {
    sendToSocket(socket.id, { type: "error", message: `maxPlayers must be ${MIN_ROOM_PLAYERS}-${MAX_ROOM_PLAYERS}` } as any);
    return;
  }

  let roomCode: string;
  do { roomCode = generateRoomCode(); } while (rooms.has(roomCode));

  const playerId = socket.id;
  const room: Room = {
    roomCode,
    roomName: cleanName(data.roomName, "Unnamed Room"),
    hostId: playerId,
    players: new Map(),
    maxPlayers,
    status: "waiting",
    createdAt: Date.now(),
    lastActivity: Date.now(),
    roundState: "menu",
    round: 1,
    roundTimer: 0,
    teamScores: { attackers: 0, defenders: 0 },
    roundEnded: false,
    respawnIndex: 0,
  };

  const team = assignTeam(room);
  const player: RoomPlayer = {
    id: playerId,
    name: cleanName(data.playerName, "Player"),
    team,
    ready: false,
    alive: true,
    health: 100,
    armor: 0,
    position: { x: 0, y: 0, z: 0 },
    rotation: 0,
    weapon: "pistol",
    ammo: WEAPONS.pistol.magazine,
    reserve: WEAPONS.pistol.reserve,
    credits: START_CREDITS,
    kills: 0,
    deaths: 0,
    lastInputTime: Date.now(),
    lastPosition: { x: 0, y: 0, z: 0 },
    disconnectedAt: null,
    reconnectToken: newReconnectToken(),
    deathTime: null,
    owned: new Set<WeaponId>(["pistol", "knife"]),
    weaponAmmo: {},
    reloadEndsAt: null,
    fireHeld: false,
  };
  room.players.set(playerId, player);

  rooms.set(roomCode, room);
  socketToRoom.set(socket.id, roomCode);
  socketToPlayerId.set(socket.id, playerId);
  socket.join(roomCode);

  sendToSocket(socket.id, {
    type: "room_created",
    roomCode,
    roomName: room.roomName,
    playerId,
    playerName: player.name,
    team,
    reconnectToken: player.reconnectToken,
  } as any);

  updateRoomPlayers(room);
  broadcastRoomList();
}

function handleJoinRoom(socket: Socket, data: C2SJoinRoom): void {
  const existingRoom = socketToRoom.get(socket.id);
  if (existingRoom) {
    sendToSocket(socket.id, { type: "error", message: "Already in a room" } as any);
    return;
  }

  const room = typeof data.roomCode === "string" ? rooms.get(data.roomCode.trim().toUpperCase()) : undefined;
  if (!room) {
    sendToSocket(socket.id, { type: "error", message: "Invalid room code" } as any);
    return;
  }

  if (room.status !== "waiting") {
    sendToSocket(socket.id, { type: "error", message: "Match already in progress" } as any);
    return;
  }

  if (connectedPlayers(room).length >= room.maxPlayers) {
    sendToSocket(socket.id, { type: "error", message: "Room is full" } as any);
    return;
  }

  const playerId = socket.id;
  const team = assignTeam(room);
  const player: RoomPlayer = {
    id: playerId,
    name: cleanName(data.playerName, "Player"),
    team,
    ready: false,
    alive: true,
    health: 100,
    armor: 0,
    position: { x: 0, y: 0, z: 0 },
    rotation: 0,
    weapon: "pistol",
    ammo: WEAPONS.pistol.magazine,
    reserve: WEAPONS.pistol.reserve,
    credits: START_CREDITS,
    kills: 0,
    deaths: 0,
    lastInputTime: Date.now(),
    lastPosition: { x: 0, y: 0, z: 0 },
    disconnectedAt: null,
    reconnectToken: newReconnectToken(),
    deathTime: null,
    owned: new Set<WeaponId>(["pistol", "knife"]),
    weaponAmmo: {},
    reloadEndsAt: null,
    fireHeld: false,
  };
  room.players.set(playerId, player);
  cancelEmptyRoomTimer(room.roomCode);
  room.lastActivity = Date.now();

  socketToRoom.set(socket.id, room.roomCode);
  socketToPlayerId.set(socket.id, playerId);
  socket.join(room.roomCode);

  sendToSocket(socket.id, {
    type: "room_joined",
    roomCode: room.roomCode,
    roomName: room.roomName,
    playerId,
    playerName: player.name,
    team,
    players: Array.from(room.players.values()).map(createPlayerInfo),
    hostId: room.hostId,
    reconnectToken: player.reconnectToken,
  } as any);
  // Everyone already in the room hears about the newcomer.
  socket.to(room.roomCode).emit("message", { type: "player_joined", player: createPlayerInfo(player) });

  updateRoomPlayers(room);
  broadcastRoomList();
}

/**
 * A client whose connection dropped gets a new socket id when Socket.IO reconnects. With the
 * token from room_created / room_joined it takes its old seat back (same id, team, score and
 * credits) instead of being refused with "Match already in progress".
 */
function handleRejoinRoom(socket: Socket, data: C2SRejoinRoom): void {
  if (socketToRoom.get(socket.id)) {
    sendToSocket(socket.id, { type: "error", message: "Already in a room" } as any);
    return;
  }
  const room = typeof data.roomCode === "string" ? rooms.get(data.roomCode.trim().toUpperCase()) : undefined;
  const player = room ? Array.from(room.players.values()).find((p) => tokenMatches(p.reconnectToken, data.reconnectToken)) : undefined;
  if (!room || !player) {
    sendToSocket(socket.id, { type: "error", message: "Rejoin failed" } as any);
    return;
  }

  // The old socket may not have timed out yet: detach it so it can no longer act for this player.
  for (const [oldSocketId, id] of socketToPlayerId) {
    if (id !== player.id || oldSocketId === socket.id) continue;
    socketToPlayerId.delete(oldSocketId);
    socketToRoom.delete(oldSocketId);
    io.sockets.sockets.get(oldSocketId)?.disconnect(true);
  }

  const wasAway = player.disconnectedAt !== null;
  player.disconnectedAt = null;
  if (wasAway && room.status === "in_progress" && !player.alive) {
    if (room.roundState === "buy" || room.roundState === "freeze") {
      player.alive = true; // nobody has fired yet this round: just stand back up at the spawn
    } else if (player.deathTime === null) {
      player.deathTime = Date.now(); // back in after the normal respawn delay
    }
  }
  player.reconnectToken = newReconnectToken(); // single use: a leaked old token is worthless
  cancelEmptyRoomTimer(room.roomCode);
  room.lastActivity = Date.now();
  if (!room.players.has(room.hostId) || room.players.get(room.hostId)?.disconnectedAt) room.hostId = player.id;

  socketToRoom.set(socket.id, room.roomCode);
  socketToPlayerId.set(socket.id, player.id);
  socket.join(room.roomCode);

  sendToSocket(socket.id, {
    type: "room_joined",
    roomCode: room.roomCode,
    roomName: room.roomName,
    playerId: player.id,
    playerName: player.name,
    team: player.team,
    players: connectedPlayers(room).map(createPlayerInfo),
    hostId: room.hostId,
    reconnectToken: player.reconnectToken,
    rejoined: true,
  } as any);
  if (room.status === "in_progress") {
    sendToSocket(socket.id, {
      type: "round_state",
      state: room.roundState,
      round: room.round,
      roundTimeLeft: room.roundTimer,
      teamScores: room.teamScores,
    } as any);
    sendToSocket(socket.id, { type: "score_update", playerId: player.id, kills: player.kills, deaths: player.deaths, credits: player.credits } as any);
  }
  if (wasAway) socket.to(room.roomCode).emit("message", { type: "player_joined", player: createPlayerInfo(player) });

  updateRoomPlayers(room);
  broadcastRoomList();
}

function handleChat(socket: Socket, data: C2SChat): void {
  const roomCode = socketToRoom.get(socket.id);
  const playerId = socketToPlayerId.get(socket.id);
  const room = roomCode ? rooms.get(roomCode) : undefined;
  const p = room && playerId ? room.players.get(playerId) : undefined;
  if (!room || !p) return;
  const raw = (data as { message?: unknown }).message;
  if (typeof raw !== "string") {
    sendToSocket(socket.id, { type: "error", message: "Invalid chat message" } as any);
    return;
  }
  // Same cleanup as player names: no control characters, bounded length.
  const message = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_CHAT_LENGTH);
  if (!message) return;
  room.lastActivity = Date.now();
  broadcastToRoom(room.roomCode, { type: "chat", playerId: p.id, playerName: p.name, message } as any);
}

function handleLeaveRoom(socket: Socket): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);

  if (room && playerId) {
    room.players.delete(playerId);
    broadcastToRoom(roomCode, { type: "player_left", playerId } as any);
    migrateHost(room, playerId);
    checkElimination(room);

    // An empty room is useless in every state, including a match in progress.
    if (connectedPlayers(room).length === 0) {
      rooms.delete(roomCode);
      cancelEmptyRoomTimer(roomCode);
    } else {
      updateRoomPlayers(room);
    }
  }

  socketToRoom.delete(socket.id);
  socketToPlayerId.delete(socket.id);
  socket.leave(roomCode);
  broadcastRoomList();
}

function handleSetReady(socket: Socket, data: C2SSetReady): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);
  if (!room || !playerId) return;

  const p = room.players.get(playerId);
  if (!p) return;
  if (typeof data.ready !== "boolean") {
    sendToSocket(socket.id, { type: "error", message: "Invalid ready value" } as any);
    return;
  }
  p.ready = data.ready;
  room.lastActivity = Date.now();
  updateRoomPlayers(room);
}

function handleSetTeam(socket: Socket, data: C2SSetTeam): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);
  if (!room || !playerId) return;
  if (room.status !== "waiting") return;

  const p = room.players.get(playerId);
  if (!p) return;
  if (!isTeamId(data.team)) {
    sendToSocket(socket.id, { type: "error", message: "Invalid team" } as any);
    return;
  }

  const counts = getTeamCounts(room);
  const targetCount = p.team === data.team ? counts[data.team] - 1 : counts[data.team];
  const otherCount = p.team === data.team ? counts[oppositeTeam(p.team)] : counts[oppositeTeam(data.team)];

  if (targetCount > otherCount + 1) {
    sendToSocket(socket.id, { type: "error", message: "Team would be unbalanced" } as any);
    return;
  }

  p.team = data.team;
  room.lastActivity = Date.now();
  updateRoomPlayers(room);
}

function handleStartMatch(socket: Socket): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);
  if (!room || !playerId) return;
  if (room.hostId !== playerId) {
    sendToSocket(socket.id, { type: "error", message: "Only host can start match" } as any);
    return;
  }
  const readyPlayers = Array.from(room.players.values()).filter(p => p.ready && !p.disconnectedAt);
  if (readyPlayers.length < 2) {
    sendToSocket(socket.id, { type: "error", message: "Need at least 2 ready players" } as any);
    return;
  }
  startMatch(room);
}

// ===== Gameplay handlers =====

function handlePlayerInput(socket: Socket, data: C2SPlayerInput): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);
  if (!room || !playerId || room.status !== "in_progress") return;

  const p = room.players.get(playerId);
  if (!p || !p.alive) return;

  // Every numeric field must be a real, finite number before it can touch player state:
  // NaN slips past every "> limit" comparison and would poison the position.
  const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (!isNum(data.moveX) || !isNum(data.moveZ) || !isNum(data.yaw) || !isNum(data.pitch)) {
    sendToSocket(socket.id, { type: "error", message: "Invalid input" } as any);
    return;
  }
  const pitch = Math.max(-1.45, Math.min(1.45, data.pitch));
  // Buy, freeze and round-end phases: players can look and switch weapons, but not move or shoot.
  const live = room.roundState === "active";

  const now = Date.now();
  room.lastActivity = now;
  // Clamp the step so a player who stood still for a while is not treated as teleporting.
  const dt = Math.min(MAX_INPUT_DT, Math.max(0, (now - p.lastInputTime) / 1000));
  p.lastInputTime = now;

  // Each axis is in [-1, 1]; diagonals (W+D etc.) are valid and get normalized below.
  if (!(Math.abs(data.moveX) <= 1) || !(Math.abs(data.moveZ) <= 1)) {
    sendToSocket(socket.id, { type: "error", message: "Invalid movement" } as any);
    return;
  }

  // Same basis vectors as the client (and handlePlayerFire): forward = (-sin yaw, -cos yaw).
  const dir = moveDirection(data.yaw, data.moveX, data.moveZ);
  const moveDist = live ? SERVER_MOVE_SPEED * dt : 0;
  if (!(moveDist <= MAX_POSITION_DELTA)) return;
  if (moveDist > 0) moveCircleAgainstBoxes(p.position, dir.x * moveDist, dir.z * moveDist, GAME.PLAYER_RADIUS, MAP_BLOCKS, GAME.MAP_X, GAME.MAP_Z);
  if (moved(p.lastPosition, p.position) || p.rotation !== data.yaw) p.transformDirty = true;
  p.rotation = data.yaw;
  p.lastPosition = { ...p.position };
  // No broadcast here: the tick loop sends one snapshot per room (broadcastSnapshot).

  finishReloadIfDue(room, p, now);

  // Semi-automatic weapons fire once per trigger press, however long it is held.
  const firing = data.fire === true;
  const shoots = triggerFires(WEAPONS[p.weapon].automatic, firing, p.fireHeld);
  p.fireHeld = firing;
  if (shoots && live) {
    handlePlayerFire(room, p, data.yaw, pitch);
  }

  if (data.reload && live) {
    startPlayerReload(p, now);
  }

  // Only weapons the player owns can be equipped, and switching never refills ammo.
  if (isWeaponId(data.switchWeapon) && data.switchWeapon !== p.weapon) {
    if (equipWeapon(p, data.switchWeapon)) {
      broadcastToRoom(room.roomCode, {
        type: "weapon_switched",
        playerId,
        weapon: data.switchWeapon,
      } as any);
    }
  }
}

function handlePlayerFire(room: Room, shooter: RoomPlayer, yaw: number, pitch: number): void {
  const spec = WEAPONS[shooter.weapon];
  const now = Date.now();
  if (shooter.reloadEndsAt !== null) return; // no shooting mid-reload
  const lastShot = (shooter as any)._lastShotTime || 0;
  if (now - lastShot < spec.interval * 1000) return;
  (shooter as any)._lastShotTime = now;

  if (shooter.ammo <= 0) return;
  shooter.ammo--;

  // Feet-level positions: the shot leaves from the eye, like the client's camera.
  const origin = { x: shooter.position.x, y: shooter.position.y + GAME.PLAYER_EYE_HEIGHT, z: shooter.position.z };
  const dir = { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) };
  const len = Math.hypot(dir.x, dir.y, dir.z);
  const ndir = { x: dir.x / len, y: dir.y / len, z: dir.z / len };

  // Walls and crates stop the bullet: nothing behind the first block in its path can be hit.
  let hitDistance = Math.min(spec.range, rayBlockDistance(origin, ndir, MAP_BLOCKS, spec.range));
  let hitTarget: RoomPlayer | null = null;
  let headshot = false;

  for (const other of room.players.values()) {
    if (other.id === shooter.id || !other.alive || other.team === shooter.team) continue;
    const hit = rayPlayerHit(origin, ndir, other.position);
    if (hit && hit.distance <= hitDistance) {
      hitDistance = hit.distance;
      hitTarget = other;
      headshot = hit.headshot;
    }
  }

  if (hitTarget) {
    // spec.headDamage already is the headshot value: don't multiply it by the head multiplier again.
    const dmg = headshot ? spec.headDamage : spec.damage;
    // Subtract from the victim's current health; never recompute it from a full 100.
    const result = applyDamage(hitTarget.health, hitTarget.armor, dmg, headshot ? "head" : "torso", false, { headMultiplier: 1 });
    hitTarget.armor = result.armor;
    hitTarget.health = result.health;

    if (result.killed) {
      hitTarget.alive = false;
      hitTarget.deathTime = Date.now();
      shooter.kills++;
      hitTarget.deaths++;
      addCredits(shooter, GAME.KILL_REWARD);
      broadcastToRoom(room.roomCode, {
        type: "player_died",
        victimId: hitTarget.id,
        killerId: shooter.id,
        weapon: shooter.weapon,
        headshot,
      } as any);
      // Both scoreboards change now: the killer's kills and credits, the victim's deaths.
      broadcastScore(room, shooter);
      broadcastScore(room, hitTarget);

      checkElimination(room);
    }

    broadcastToRoom(room.roomCode, {
      type: "shoot_validated",
      shooterId: shooter.id,
      hit: true,
      targetId: hitTarget.id,
      headshot,
      damage: result.damageDealt,
      ammo: shooter.ammo,
    } as any);
  } else {
    broadcastToRoom(room.roomCode, {
      type: "shoot_validated",
      shooterId: shooter.id,
      hit: false,
      targetId: null,
      headshot: false,
      damage: 0,
      ammo: shooter.ammo,
    } as any);
  }
}

/** Starts a timed reload; the magazine is only refilled when it finishes (see finishReloadIfDue). */
function startPlayerReload(player: RoomPlayer, now: number): void {
  const spec = WEAPONS[player.weapon];
  if (player.reloadEndsAt !== null || player.ammo >= spec.magazine || player.reserve <= 0) return;
  player.reloadEndsAt = now + spec.reload * 1000;
}

function finishReloadIfDue(room: Room, player: RoomPlayer, now: number): void {
  if (player.reloadEndsAt === null || now < player.reloadEndsAt) return;
  player.reloadEndsAt = null;
  handlePlayerReload(room, player);
}

function handlePlayerReload(room: Room, player: RoomPlayer): void {
  const spec = WEAPONS[player.weapon];
  if (player.ammo >= spec.magazine || player.reserve <= 0) return;
  const needed = spec.magazine - player.ammo;
  const moved = Math.min(needed, player.reserve);
  player.ammo += moved;
  player.reserve -= moved;

  broadcastToRoom(room.roomCode, {
    type: "reloaded",
    playerId: player.id,
    ammo: player.ammo,
    reserve: player.reserve,
  } as any);
}

function handlePurchase(socket: Socket, data: C2SPurchase): void {
  const roomCode = socketToRoom.get(socket.id);
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  const playerId = socketToPlayerId.get(socket.id);
  if (!room || !playerId || room.roundState !== "buy") return;

  const p = room.players.get(playerId);
  if (!p || !p.alive) return;
  if (!Number.isFinite(p.credits)) p.credits = 0;

  const item = (data as { item?: unknown }).item;
  const sendScore = () => broadcastToRoom(room.roomCode, {
    type: "score_update",
    playerId: p.id,
    kills: p.kills,
    deaths: p.deaths,
    credits: p.credits,
  } as any);

  if (item === "armor") {
    const cost = EQUIPMENT.armor.cost;
    if (p.armor >= MAX_ARMOR) {
      sendToSocket(socket.id, { type: "error", message: "Armor already full" } as any);
      return;
    }
    if (p.credits < cost) {
      sendToSocket(socket.id, { type: "error", message: "Insufficient funds" } as any);
      return;
    }
    p.credits -= cost;
    p.armor = Math.min(MAX_ARMOR, p.armor + 50);
    sendScore();
    return;
  }

  if (!isWeaponId(item)) {
    sendToSocket(socket.id, { type: "error", message: "Unknown item" } as any);
    return;
  }
  const spec = WEAPONS[item];
  if (!Number.isFinite(spec.cost) || spec.cost <= 0) {
    sendToSocket(socket.id, { type: "error", message: "Item cannot be bought" } as any);
    return;
  }
  if (p.owned.has(item)) {
    sendToSocket(socket.id, { type: "error", message: "Already owned" } as any);
    return;
  }
  if (p.credits < spec.cost) {
    sendToSocket(socket.id, { type: "error", message: "Insufficient funds" } as any);
    return;
  }
  p.credits -= spec.cost;
  p.owned.add(item);
  delete p.weaponAmmo[item];
  equipWeapon(p, item);
  broadcastToRoom(room.roomCode, {
    type: "weapon_switched",
    playerId: p.id,
    weapon: item,
  } as any);
  sendScore();
}

// ===== Server tick loop =====

function moved(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean {
  return a.x !== b.x || a.y !== b.y || a.z !== b.z;
}

/** One message per room per tick with every player that moved or turned, instead of one per input. */
function broadcastSnapshot(room: Room): void {
  const players: Array<{ playerId: string; position: { x: number; y: number; z: number }; rotation: number }> = [];
  for (const p of room.players.values()) {
    if (!p.transformDirty) continue;
    p.transformDirty = false;
    players.push({ playerId: p.id, position: { ...p.position }, rotation: p.rotation });
  }
  if (players.length) broadcastToRoom(room.roomCode, { type: "player_snapshot", players } as any);
}

/** Removes rooms that can never be used again so they stop counting against MAX_ROOMS. */
function sweepRooms(now: number): void {
  let removed = false;
  for (const [code, room] of rooms) {
    // Drop players who disconnected mid-match and never came back.
    let dropped = false;
    for (const [id, p] of room.players) {
      if (p.disconnectedAt && now - p.disconnectedAt > DISCONNECTED_PLAYER_TTL_MS) { room.players.delete(id); dropped = true; }
    }
    if (dropped && room.players.size > 0) updateRoomPlayers(room);
    const connected = Array.from(room.players.values()).some((p) => !p.disconnectedAt);
    const idleFor = now - room.lastActivity;
    if (room.players.size === 0 || (!connected && idleFor > EMPTY_ROOM_GRACE_MS) || idleFor > ROOM_IDLE_TTL_MS) {
      rooms.delete(code);
      cancelEmptyRoomTimer(code);
      broadcastToRoom(code, { type: "room_closed", reason: room.players.size === 0 || !connected ? "empty" : "idle" } as any);
      removed = true;
    }
  }
  if (removed) broadcastRoomList();
}

let lastSweep = Date.now();
const tickTimer = setInterval(() => {
  const tickNow = Date.now();
  if (tickNow - lastSweep >= 1000) {
    lastSweep = tickNow;
    sweepRooms(tickNow);
  }
  for (const room of rooms.values()) {
    if (room.status !== "in_progress") continue;
    broadcastSnapshot(room);
    tickRound(room, 1 / TICK_RATE);
    if (room.status !== "in_progress") continue;

    // Server-authoritative respawn: dead players return to a team spawn after
    // RESPAWN_DELAY, no more than once per death, and only while the round is live.
    if (room.roundState !== "active") continue;
    const now = Date.now();
    for (const p of room.players.values()) {
      if (p.alive || !p.deathTime) continue;
      if (now - p.deathTime < RESPAWN_DELAY) continue;
      const spawns = p.team === "attackers" ? ATTACKER_SPAWNS : DEFENDER_SPAWNS;
      const pos = spawns[room.respawnIndex % spawns.length];
      room.respawnIndex++;
      p.position = { x: pos[0], y: 0, z: pos[1] };
      p.lastPosition = { ...p.position };
      p.rotation = 0;
      p.health = 100;
      p.armor = 0;
      p.alive = true;
      resetLoadout(p);
      p.deathTime = null;

      broadcastToRoom(room.roomCode, {
        type: "player_respawned",
        playerId: p.id,
        position: p.position,
        team: p.team,
      } as any);
      broadcastToRoom(room.roomCode, {
        type: "score_update",
        playerId: p.id,
        kills: p.kills,
        deaths: p.deaths,
        credits: p.credits,
      } as any);
    }
  }
}, 1000 / TICK_RATE);

// Stop the game loop and pending room timers when the server closes, so the process can exit.
// Graceful shutdown for container restarts: tell players, stop the loop, close sockets, exit.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down`);
  for (const code of rooms.keys()) broadcastToRoom(code, { type: "room_closed", reason: "server_shutdown" } as any);
  setTimeout(() => process.exit(0), 5000).unref(); // never hang a restart
  io.close(() => process.exit(0));
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

httpServer.on("close", () => {
  clearInterval(tickTimer);
  for (const timer of emptyRoomTimers.values()) clearTimeout(timer);
  emptyRoomTimers.clear();
});

httpServer.listen(PORT, () => {
  console.log(`[server] SANDLINE multiplayer server listening on port ${PORT}`);
});

export { httpServer, io };
