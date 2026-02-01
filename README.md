# Scotland Yard REST API Server

REST API server that bridges the Godot game client with the Solana Scotland Yard program.

## Setup

```bash
cd scotland-yard-api
npm install
```

## Configuration

Set environment variables (optional):
- `PORT` - Server port (default: 3000)
- `SOLANA_CLUSTER` - `devnet` or `localnet` (default: `devnet`)
- `SERVER_KEYPAIR` - Path to server keypair JSON file (optional)
- **`TEST_MODE`** - Set to `true` for Godot web export: server signs transactions, loads keypair from `~/.config/solana/id.json`. No client-side signing required.

**Note:** The API expects the Scotland Yard program to be in `../scotland-yard-program/`. Make sure both folders are at the same level.

### Test mode (Godot web export)

When Godot web export can't sign transactions:

1. **`TEST_MODE=true`**  
   - Server loads keypair from `~/.config/solana/id.json` (Solana CLI default).  
   - That keypair is the payer/signer (e.g. `7cBvpuynqNPb66hLAitXXRPsaK8UKNa45zsoCa7rqKou` if that's your `id.json`).  
   - Ensure `~/.config/solana/id.json` exists (`solana-keygen new` if needed).

2. **`use_server_keypair: true`** in request body  
   - Use on existing endpoints: `/api/game/create`, `/api/game/join`, `/api/game/move/mrx`, `/api/game/move/detective`, `/api/game/reveal`.  
   - Omit `wallet`; server uses its keypair as Mr. X or detective and signs.

3. **Test-only endpoints** (always server signing, no `wallet` needed):  
   - `POST /api/game/create-test`  
   - `POST /api/game/join-test`  
   - `POST /api/game/move/mrx-test`  
   - `POST /api/game/move/detective-test`

**Godot desktop / test wallet:**  
When running Godot on desktop (no Phantom), the game client uses these test endpoints automatically — no intent, no signature. Ensure the API runs with `TEST_MODE=true` or `HACKATHON_DEMO=true` and `BASE_URL` in Godot points at the API (e.g. `http://localhost:3000`).

```bash
TEST_MODE=true npm run dev
```

### Hackathon demo (test endpoints only, devnet, no client signing)

Use **only** test endpoints. RPC defaults to `https://api.devnet.solana.com`; create-test tries multiple devnet RPCs if the primary fails. Override with `RPC_URL` to pin one endpoint. Server keypair from `~/.config/solana/id.json` signs everything.

```bash
HACKATHON_DEMO=true npm run dev
# or
npm run dev:hackathon
```

**Allowed endpoints:**

| Method | Endpoint | Body (JSON) |
|--------|----------|-------------|
| POST | `/api/game/create-test` | `encrypted_position` (32 bytes), optional `game_id`, `max_detectives`, `max_rounds` |
| POST | `/api/game/join-test` | `game_pda`, `starting_position` |
| POST | `/api/game/move/mrx-test` | `game_pda`, `encrypted_position`, `transport` (0–3) |
| POST | `/api/game/move/detective-test` | `game_pda`, `detective_index`, `new_position`, `transport` |
| GET | `/api/game/state` | Query: `game_pda` |
| GET | `/health` | — |

All other routes return `404`. No wallet or client signatures required.

**RPC:** Default is `https://api.devnet.solana.com`. Create-test auto-falls back to `drpc.org`, `ankr`, `genesysgo` if the primary fails. Set `RPC_URL` to use a single endpoint.

#### fetch failed / 403 / All RPCs failed

Create-test tries 5 devnet RPCs (api.devnet.solana.com, drpc, onfinality, ankr, tatum) + localhost. If all fail (e.g. network/firewall):

1. **Try a specific RPC:**
   ```bash
   RPC_URL=https://api.devnet.solana.com HACKATHON_DEMO=true npm run dev
   ```

2. **Use local validator** (works offline):
   ```bash
   # Terminal 1: run validator
   solana-test-validator
   # Terminal 2: deploy program (from scotland-yard-program/)
   anchor deploy --provider.cluster localnet
   # Terminal 3: run API against localhost
   RPC_URL=http://localhost:8899 HACKATHON_DEMO=true npm run dev
   ```

#### StructError on getLatestBlockhash (Ankr RPC)

If you use `RPC_URL=https://rpc.ankr.com/solana_devnet` and get `StructError: Expected the value to satisfy a union`, the create-test endpoint has a fallback that fetches the blockhash via raw RPC. Other endpoints may still fail—use the default RPC or `devnet.genesysgo.net` instead.

#### "Transaction failed to sanitize accounts offsets" on create-test

If you see this error:

1. **Keypair:** Ensure `~/.config/solana/id.json` exists and matches the server wallet (e.g. `7cBv...`). Run `solana address` and check it matches `/health`’s `server_wallet`.
2. **Dependencies:** Run `rm -rf node_modules package-lock.json && npm install` and restart the server.
3. **Node:** Use Node 18+ (e.g. `node -v`). The API is tested with Node 20.
4. **RPC:** The default `https://api.devnet.solana.com` is used. You can try `RPC_URL=...` if you have another devnet RPC; some third‑party RPCs use a different `getLatestBlockhash` format and may break.

### Sign Intent flow (Phantom / no transaction signing)

Instead of signing a Solana transaction, the client signs a **message** (e.g. with Phantom `signMessage`). The server verifies the signature and submits the transaction itself.

**Step 1 – Get intent (message to sign)**

- **Create game:**  
  `POST /api/game/intent`  
  Body: `{ "wallet": "...", "action": "create_game", "encrypted_position": [...], "max_detectives": 3 }`  
  Response: `{ "intent_id": "...", "message": "Scotland Yard: Create game\nWallet: ...\nIntent: ...\nTimestamp: ..." }`

- **Move:**  
  `POST /api/game/move/intent`  
  Body: `{ "wallet": "...", "action": "move_mrx" | "move_detective", "game_pda": "...", ... }`  
  - `move_mrx`: also `encrypted_position`, `transport`  
  - `move_detective`: also `detective_index`, `new_position`, `transport`  
  Response: `{ "intent_id": "...", "message": "..." }`

**Step 2 – Client signs the `message`** with Phantom (UTF-8; often `signMessage(new TextEncoder().encode(message))`), then base58‑encodes the signature.

**Step 3 – Submit with signature**

- **Create:**  
  `POST /api/game/create`  
  Body: `{ "wallet": "...", "intent_id": "...", "signature": "<base58>", "encrypted_position": [...], "max_detectives": 3 }`  
  Response: `{ "game_id": "...", "game_pda": "..." }`

- **Move Mr. X:**  
  `POST /api/game/move/mrx`  
  Body: `{ "wallet": "...", "intent_id": "...", "signature": "<base58>", "game_pda": "...", "encrypted_position": [...], "transport": 0 }`  
  Response: `{ "success": true, "transaction": "..." }`

- **Move detective:**  
  `POST /api/game/move/detective`  
  Body: `{ "wallet": "...", "intent_id": "...", "signature": "<base58>", "game_pda": "...", "detective_index": 1, "new_position": 29, "transport": 0 }`  
  Response: `{ "success": true, "transaction": "..." }`

Intents expire after 5 minutes and are single‑use.

## Running

```bash
# Production
npm start

# Development (with auto-reload)
npm run dev
```

## API Endpoints

### POST /api/game/create
Create a new game as Mr. X.

**Request:**
```json
{
  "wallet": "string (PublicKey)",
  "encrypted_position": [number[] (32 bytes)],
  "max_detectives": 3,
  "max_rounds": 24
}
```

**Response:**
```json
{
  "game_id": "string",
  "game_pda": "string",
  "transaction": "string (signature)"
}
```

### POST /api/game/join
Join a game as a detective.

**Request:**
```json
{
  "game_pda": "string",
  "wallet": "string (PublicKey)",
  "starting_position": 13
}
```

**Response:**
```json
{
  "detective_index": 1,
  "transaction": "string"
}
```

### POST /api/game/move/mrx
Move Mr. X to a new encrypted position.

**Request:**
```json
{
  "game_pda": "string",
  "wallet": "string (PublicKey)",
  "encrypted_position": [number[] (32 bytes)],
  "transport": 0
}
```

**Transport values:** 0=Taxi, 1=Bus, 2=Underground, 3=Ferry

**Response:**
```json
{
  "success": true,
  "transaction": "string"
}
```

### POST /api/game/move/detective
Move a detective to a new position.

**Request:**
```json
{
  "game_pda": "string",
  "wallet": "string (PublicKey)",
  "detective_index": 1,
  "new_position": 16,
  "transport": 0
}
```

**Response:**
```json
{
  "success": true,
  "transaction": "string"
}
```

### GET /api/game/state
Get current game state.

**Query Parameters:**
- `game_pda` - Game state PDA address

**Response:**
```json
{
  "game_id": 1234567890,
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

**Status values:** 0=WaitingForPlayers, 1=Active, 2=MrXWins, 3=DetectivesWin, 4=Cancelled

### POST /api/game/reveal
Mr. X reveals their position.

**Request:**
```json
{
  "game_pda": "string",
  "wallet": "string (PublicKey)",
  "revealed_position": 13
}
```

**Response:**
```json
{
  "success": true,
  "transaction": "string"
}
```

### GET /health
Health check endpoint.

**Response:**
```json
{
  "status": "ok",
  "cluster": "devnet",
  "program_id": "CDCd6YhgMBQtKvaUvD2HB9hAGKxJeWMr9AvQmsjYsKok"
}
```

## Project Structure

```
scotland-yard-api/          # This API server
scotland-yard-program/      # Solana program (sibling directory)
  └── target/
      └── idl/
          └── scotland_yard_program.json
```

## Important Notes

⚠️ **Security Warning:** This server currently uses a server-side wallet for signing transactions. In production, you should:

1. **Implement proper authentication** - Verify wallet ownership
2. **Use client-side signing** - Have clients sign transactions themselves
3. **Add rate limiting** - Prevent abuse
4. **Validate inputs** - Sanitize all user inputs
5. **Add CORS restrictions** - Only allow your Godot client domain

See `SECURITY.md` for more details.

## Example Usage

```bash
# Create a game
curl -X POST http://localhost:3000/api/game/create \
  -H "Content-Type: application/json" \
  -d '{
    "wallet": "YOUR_WALLET_PUBKEY",
    "encrypted_position": [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,13],
    "max_detectives": 3,
    "max_rounds": 24
  }'

# Get game state
curl "http://localhost:3000/api/game/state?game_pda=GAME_PDA_ADDRESS"
```
