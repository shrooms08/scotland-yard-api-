# Scotland Yard API – Endpoint Reference

Base URL: `http://localhost:3000` (or your `PORT`).

---

## Hackathon demo (test-only, no wallet signing)

Run with `HACKATHON_DEMO=true` or `npm run dev:hackathon`. RPC: **https://api.devnet.solana.com**. Server keypair `~/.config/solana/id.json` signs all tx.

| Method | Endpoint | Body |
|--------|----------|------|
| POST | `/api/game/create-test` | `encrypted_position` (32 bytes), optional `max_detectives`, `max_rounds` |
| POST | `/api/game/join-test` | `game_pda`, `starting_position` |
| POST | `/api/game/move/mrx-test` | `game_pda`, `encrypted_position`, `transport` (0–3) |
| POST | `/api/game/move/detective-test` | `game_pda`, `detective_index`, `new_position`, `transport` |
| GET | `/api/game/state` | Query: `game_pda` |
| GET | `/health` | — |

All other routes return `404`.

---

## Health

### `GET /health`

**Response (200):**
```json
{
  "status": "ok",
  "cluster": "devnet",
  "program_id": "CDCd6YhgMBQtKvaUvD2HB9hAGKxJeWMr9AvQmsjYsKok"
}
```
When `TEST_MODE=true`, also includes:
```json
{
  "test_mode": true,
  "server_wallet": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

## Sign-intent flow (create game)

### `POST /api/game/intent`

Get a message to sign (e.g. with Phantom `signMessage`). Use the same `wallet` and `encrypted_position` when calling `POST /api/game/create` with `intent_id` + `signature`.

**Request body:**
```json
{
  "wallet": "string (Solana public key)",
  "action": "create_game",
  "encrypted_position": [0, 0, ..., 0],
  "max_detectives": 3
}
```
- `wallet`: required  
- `action`: must be `"create_game"`  
- `encrypted_position`: required; array of 32 numbers (0–255)  
- `max_detectives`: optional; default `3`  

**Response (200):**
```json
{
  "intent_id": "hex string",
  "message": "Scotland Yard: Create game\nWallet: ...\nIntent: ...\nTimestamp: ..."
}
```
Client signs `message` (UTF-8), base58-encodes the signature, then sends it to `POST /api/game/create`.

**Errors:** `400` (missing/invalid fields), `500` (server error).

---

### `POST /api/game/create`

Create a game. Two modes:

1. **Intent flow** (recommended with Phantom): send `intent_id` + `signature` from the intent step.  
2. **Legacy**: send `wallet` (or `use_server_keypair: true`) and no `intent_id`/`signature`.

#### Intent flow

**Request body:**
```json
{
  "wallet": "string (public key)",
  "intent_id": "string from /api/game/intent",
  "signature": "string (base58-encoded Ed25519 signature of message)",
  "encrypted_position": [0, 0, ..., 0],
  "max_detectives": 3
}
```
- `wallet`, `intent_id`, `signature`, `encrypted_position`: required  
- `max_detectives`: optional; default `3`  
- `max_rounds`: not used in intent flow; server uses default  

**Response (200):**
```json
{
  "game_id": "string",
  "game_pda": "string (PDA address)"
}
```
No `transaction` in response.

**Errors:** `400` (missing fields, invalid/expired intent, wallet mismatch), `401` (invalid signature), `500` (server error).

---

#### Legacy (no intent)

**Request body:**
```json
{
  "wallet": "string (public key)",
  "encrypted_position": [0, 0, ..., 0],
  "max_detectives": 3,
  "max_rounds": 24,
  "use_server_keypair": false
}
```
- **Either** `wallet` **or** `use_server_keypair: true` required.  
- `encrypted_position`: required (32 bytes).  
- `max_detectives`: optional; default `3`.  
- `max_rounds`: optional; default `24`.  

**Response (200):**
```json
{
  "game_id": "string",
  "game_pda": "string",
  "transaction": "string (Solana tx signature)"
}
```
If `use_server_keypair: true`, also:
```json
{
  "wallet_used": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

## Sign-intent flow (moves)

### `POST /api/game/move/intent`

Get a message to sign for a move. Use the same `wallet` (and move params) when calling `POST /api/game/move/mrx` or `POST /api/game/move/detective` with `intent_id` + `signature`.

**Request body – move_mrx:**
```json
{
  "wallet": "string (public key)",
  "action": "move_mrx",
  "game_pda": "string (game state PDA)",
  "encrypted_position": [0, 0, ..., 0],
  "transport": 0
}
```
- `transport`: `0` Taxi, `1` Bus, `2` Underground, `3` Ferry  

**Request body – move_detective:**
```json
{
  "wallet": "string (public key)",
  "action": "move_detective",
  "game_pda": "string (game state PDA)",
  "detective_index": 1,
  "new_position": 29,
  "transport": 0
}
```

**Response (200):**
```json
{
  "intent_id": "hex string",
  "message": "Scotland Yard: Move Mr. X\nWallet: ...\nIntent: ...\nTimestamp: ..."
}
```
(or `"Move detective"` for `move_detective`.)

---

### `POST /api/game/move/mrx`

Move Mr. X. **Either** intent flow (**`intent_id` + `signature`**) **or** legacy (**`wallet`** or **`use_server_keypair`**).

**Request body (intent flow):**
```json
{
  "wallet": "string",
  "intent_id": "string",
  "signature": "string (base58)",
  "game_pda": "string",
  "encrypted_position": [0, 0, ..., 0],
  "transport": 0
}
```

**Request body (legacy):**
```json
{
  "game_pda": "string",
  "wallet": "string",
  "encrypted_position": [0, 0, ..., 0],
  "transport": 0,
  "use_server_keypair": false
}
```
- **Either** `wallet` **or** `use_server_keypair: true` (legacy).  
- `game_pda`, `encrypted_position`, `transport`: always required.  

**Response (200):**
```json
{
  "success": true,
  "transaction": "string (tx signature)"
}
```
With `use_server_keypair: true`: also `"wallet_used": "..."`.

**Errors:** `400`, `401` (invalid signature), `500`.

---

### `POST /api/game/move/detective`

Move a detective. Same two modes as move Mr. X.

**Request body (intent flow):**
```json
{
  "wallet": "string",
  "intent_id": "string",
  "signature": "string (base58)",
  "game_pda": "string",
  "detective_index": 1,
  "new_position": 29,
  "transport": 0
}
```

**Request body (legacy):**
```json
{
  "game_pda": "string",
  "wallet": "string",
  "detective_index": 1,
  "new_position": 29,
  "transport": 0,
  "use_server_keypair": false
}
```
- **Either** `wallet` **or** `use_server_keypair: true` (legacy).  
- `game_pda`, `detective_index`, `new_position`, `transport`: always required.  

**Response (200):**
```json
{
  "success": true,
  "transaction": "string"
}
```
With `use_server_keypair: true`: also `"wallet_used": "..."`.

---

## Other game endpoints

### `POST /api/game/join`

**Request body:**
```json
{
  "game_pda": "string",
  "wallet": "string",
  "starting_position": 26,
  "use_server_keypair": false
}
```
- **Either** `wallet` **or** `use_server_keypair: true` required.  
- `game_pda`, `starting_position`: required.  

**Response (200):**
```json
{
  "detective_index": 1,
  "transaction": "string"
}
```
With `use_server_keypair: true`: also `"wallet_used": "..."`.

---

### `GET /api/game/state`

**Query params:** `game_pda` (required).

**Example:** `GET /api/game/state?game_pda=...`

**Response (200):**
```json
{
  "game_id": 1737923456789,
  "detective_positions": [26, 29, 0],
  "current_turn": 0,
  "round": 1,
  "status": 1,
  "mr_x_last_transport": 0,
  "last_revealed_position": 0,
  "detective_count": 2,
  "max_detectives": 3
}
```
- `status`: `0` WaitingForPlayers, `1` Active, `2` MrXWins, `3` DetectivesWin, `4` Cancelled  
- `mr_x_last_transport`: `0` Taxi, `1` Bus, `2` Underground, `3` Ferry  

---

### `POST /api/game/reveal`

**Request body:**
```json
{
  "game_pda": "string",
  "wallet": "string",
  "revealed_position": 13,
  "use_server_keypair": false
}
```
- **Either** `wallet` **or** `use_server_keypair: true` required.  
- `game_pda`, `revealed_position`: required.  

**Response (200):**
```json
{
  "success": true,
  "transaction": "string"
}
```
With `use_server_keypair: true`: also `"wallet_used": "..."`.

---

## Test-only endpoints (`TEST_MODE=true`)

No `wallet`; server uses `~/.config/solana/id.json` as signer.

### `POST /api/game/create-test`

**Request body:**
```json
{
  "encrypted_position": [0, 0, ..., 0],
  "max_detectives": 3,
  "max_rounds": 24
}
```
Only `encrypted_position` required.

**Response (200):**
```json
{
  "game_id": "string",
  "game_pda": "string",
  "transaction": "string",
  "wallet_used": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

### `POST /api/game/join-test`

**Request body:**
```json
{
  "game_pda": "string",
  "starting_position": 26
}
```

**Response (200):**
```json
{
  "detective_index": 1,
  "transaction": "string",
  "wallet_used": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

### `POST /api/game/move/mrx-test`

**Request body:**
```json
{
  "game_pda": "string",
  "encrypted_position": [0, 0, ..., 0],
  "transport": 0
}
```

**Response (200):**
```json
{
  "success": true,
  "transaction": "string",
  "wallet_used": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

### `POST /api/game/move/detective-test`

**Request body:**
```json
{
  "game_pda": "string",
  "detective_index": 1,
  "new_position": 29,
  "transport": 0
}
```

**Response (200):**
```json
{
  "success": true,
  "transaction": "string",
  "wallet_used": "7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou"
}
```

---

## Error responses

All errors return JSON, e.g.:

```json
{
  "error": "Missing required fields: wallet, intent_id, signature, encrypted_position"
}
```

Common status codes: `400` (bad request), `401` (invalid signature), `500` (server error).

---

## Quick reference

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/health` | GET | Health check |
| `/api/game/intent` | POST | Intent for **create** (returns `intent_id`, `message`) |
| `/api/game/move/intent` | POST | Intent for **move_mrx** / **move_detective** |
| `/api/game/create` | POST | Create game (intent or legacy) |
| `/api/game/create-test` | POST | Create game (test mode; no wallet) |
| `/api/game/join-test` | POST | Join as detective (test mode; no wallet) |
| `/api/game/join` | POST | Join as detective |
| `/api/game/move/mrx` | POST | Move Mr. X (intent or legacy) |
| `/api/game/move/mrx-test` | POST | Move Mr. X (test mode) |
| `/api/game/move/detective` | POST | Move detective (intent or legacy) |
| `/api/game/move/detective-test` | POST | Move detective (test mode) |
| `/api/game/state` | GET | Get game state (`?game_pda=...`) |
| `/api/game/reveal` | POST | Mr. X reveals position |
