import express from 'express';
import cors from 'cors';
import { Connection, PublicKey, Keypair, SystemProgram, Transaction, sendAndConfirmRawTransaction } from '@solana/web3.js';
import { Program, AnchorProvider, Wallet } from '@coral-xyz/anchor';
import BN from 'bn.js';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import os from 'os';
import crypto from 'crypto';
import bs58 from 'bs58';
import { ed25519 } from '@noble/curves/ed25519';
import { encryptValue } from '@inco/solana-sdk/encryption';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Configuration
const PROGRAM_ID = new PublicKey('CDCd6YhgMBQtKvaUvD2HB9hAGKxJeWMr9AvQmsjYsKok');
const HACKATHON_DEMO = process.env.HACKATHON_DEMO === 'true';
const TEST_MODE = process.env.TEST_MODE === 'true' || HACKATHON_DEMO;

// Hackathon demo: devnet only, server keypair signs everything, only test endpoints
const CLUSTER = HACKATHON_DEMO ? 'devnet' : (process.env.SOLANA_CLUSTER || 'devnet');
// Public Solana RPC first — more reliable for create_game; Helius can hit sanitize errors
const DEVNET_RPC_LIST = [
  'https://api.devnet.solana.com',
  'https://devnet.helius-rpc.com/?api-key=f11e8e47-32c8-4811-a159-114deff61d38',
  'https://solana-devnet.drpc.org',
  'https://solana-devnet.api.onfinality.io/public',
  'https://rpc.ankr.com/solana_devnet',
  'https://solana-devnet.gateway.tatum.io',
];
const RPC_URL = process.env.RPC_URL || (CLUSTER === 'devnet' ? DEVNET_RPC_LIST[0] : 'http://127.0.0.1:8899');
const RPC_FETCH_TIMEOUT_MS = 25000;

const PORT = process.env.PORT || 3000;

// Server wallet for signing transactions
// TEST_MODE / HACKATHON_DEMO: load from ~/.config/solana/id.json
let serverWallet;
function loadServerWallet() {
  let keypairPath;
  if (TEST_MODE || HACKATHON_DEMO) {
    keypairPath = join(os.homedir(), '.config', 'solana', 'id.json');
    if (!existsSync(keypairPath)) {
      console.error(`✗ Keypair not found at ${keypairPath}`);
      console.error('  Run: solana-keygen new (or ensure ~/.config/solana/id.json exists)');
      process.exit(1);
    }
    console.log(`✓ Loading server keypair from ${keypairPath}`);
  } else {
    keypairPath = process.env.SERVER_KEYPAIR || join(__dirname, '../scotland-yard-program/target/deploy/scotland_yard_program-keypair.json');
  }
  try {
    const keypairData = JSON.parse(readFileSync(keypairPath, 'utf8'));
    return new Wallet(Keypair.fromSecretKey(Uint8Array.from(keypairData)));
  } catch (e) {
    if (TEST_MODE || HACKATHON_DEMO) {
      console.error('✗ Failed to load keypair:', e.message);
      process.exit(1);
    }
    console.warn('No server keypair found, generating new one (not for production!)');
    return new Wallet(Keypair.generate());
  }
}
serverWallet = loadServerWallet();
const SERVER_WALLET_PUBKEY = serverWallet.publicKey.toString();
if (TEST_MODE || HACKATHON_DEMO) {
  console.log(`  Server signer (payer): ${SERVER_WALLET_PUBKEY}`);
}
if (HACKATHON_DEMO) {
  console.log('  HACKATHON_DEMO: only test endpoints, devnet, no client signing');
}

// Initialize connection and provider
const connection = new Connection(RPC_URL, 'confirmed');
const provider = new AnchorProvider(connection, serverWallet, {
  commitment: 'confirmed',
  preflightCommitment: 'confirmed',
});

// Load IDL from local file
const idlPath = join(__dirname, 'scotland_yard_program.json');
let idl;
try {
  idl = JSON.parse(readFileSync(idlPath, 'utf8'));
  console.log('✓ Loaded IDL from:', idlPath);
  
  // Validate IDL structure
  if (!idl.accounts || !Array.isArray(idl.accounts)) {
    console.warn('⚠ IDL missing or invalid accounts array');
  } else {
    console.log(`✓ IDL contains ${idl.accounts.length} account(s)`);
  }
  
  if (!idl.instructions || !Array.isArray(idl.instructions)) {
    console.warn('⚠ IDL missing or invalid instructions array');
  } else {
    console.log(`✓ IDL contains ${idl.instructions.length} instruction(s)`);
  }
} catch (error) {
  console.error('✗ Failed to load IDL:', error.message);
  process.exit(1);
}

// Initialize program
// Note: In Anchor 0.31.0+, use Program(idl, provider) instead of Program(idl, programId, provider)
// The program ID is extracted from the IDL's address field
let program;
try {
  program = new Program(idl, provider);
  console.log('✓ Program initialized successfully');
  console.log(`  Program ID from IDL: ${program.programId.toString()}`);
} catch (error) {
  console.error('✗ Failed to initialize program:', error.message);
  console.error('Error details:', error);
  process.exit(1);
}

const app = express();
app.use(cors());
app.use(express.json());

// Hackathon demo: only allow test endpoints + health + get state + encrypt
const TEST_ROUTES = new Set([
  '/health',
  '/api/encrypt',
  '/api/game/create-test',
  '/api/game/join-test',
  '/api/game/move/mrx-test',
  '/api/game/move/detective-test',
  '/api/game/reveal-test',
  '/api/game/state',
]);
app.use((req, res, next) => {
  if (HACKATHON_DEMO && !TEST_ROUTES.has(req.path)) {
    return res.status(404).json({ error: 'Hackathon demo: only test endpoints allowed.', allowed: [...TEST_ROUTES] });
  }
  next();
});

// Helper: Get game state PDA
function getGameStatePDA(mrXPubkey, gameId) {
  const [pda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from('game'),
      mrXPubkey.toBuffer(),
      new BN(gameId).toArrayLike(Buffer, 'le', 8),
    ],
    PROGRAM_ID
  );
  return pda;
}

// Helper: Convert wallet string to PublicKey
function parseWallet(walletString) {
  try {
    return new PublicKey(walletString);
  } catch (e) {
    throw new Error(`Invalid wallet address: ${walletString}`);
  }
}

// Helper: Convert transport number to enum
function transportToEnum(transportNum) {
  const n = Number(transportNum);
  const transports = {
    0: { taxi: {} },
    1: { bus: {} },
    2: { underground: {} },
    3: { ferry: {} },
  };
  return transports[n] ?? transports[0];
}

// --- Sign Intent flow ---
const INTENT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const intents = new Map();

function generateIntentId() {
  return crypto.randomBytes(16).toString('hex');
}

function buildIntentMessage(actionLabel, wallet, intentId, timestamp) {
  const ts = Math.floor(timestamp / 1000);
  return `Scotland Yard: ${actionLabel}\nWallet: ${wallet}\nIntent: ${intentId}\nTimestamp: ${ts}`;
}

function verifyIntentSignature(message, signatureBase58, publicKey) {
  try {
    const msgBytes = Buffer.from(message, 'utf8');
    const sigBytes = bs58.decode(signatureBase58);
    const pubBytes = publicKey.toBuffer ? publicKey.toBuffer() : Buffer.from(publicKey);
    return ed25519.verify(sigBytes, msgBytes, new Uint8Array(pubBytes));
  } catch {
    return false;
  }
}

function getAndConsumeIntent(intentId) {
  const entry = intents.get(intentId);
  if (!entry) return null;
  intents.delete(intentId);
  if (Date.now() - entry.createdAt > INTENT_TTL_MS) return null;
  return entry;
}

function pruneExpiredIntents() {
  const now = Date.now();
  for (const [id, entry] of intents.entries()) {
    if (now - entry.createdAt > INTENT_TTL_MS) intents.delete(id);
  }
}
setInterval(pruneExpiredIntents, 60 * 1000);

// POST /api/encrypt — Inco Lightning: encrypt position for Mr. X
app.post('/api/encrypt', async (req, res) => {
  try {
    const { value } = req.body;
    if (value === undefined || value === null) {
      return res.status(400).json({ error: 'Missing required field: value (position 1-199)' });
    }
    const position = Number(value);
    if (!Number.isInteger(position) || position < 1 || position > 199) {
      return res.status(400).json({ error: 'value must be an integer between 1 and 199' });
    }

    const encryptedHex = await encryptValue(position);
    const encryptedBuffer = Buffer.from(encryptedHex, 'hex');
    const bytes = new Uint8Array(32);
    const copyLen = Math.min(32, encryptedBuffer.length);
    bytes.set(encryptedBuffer.subarray(0, copyLen), 0);

    res.json({ encrypted_position: Array.from(bytes) });
  } catch (error) {
    console.error('Error encrypting position:', error);
    res.status(500).json({ error: error.message || 'Encryption failed' });
  }
});

// POST /api/game/intent — get message to sign (create_game)
app.post('/api/game/intent', (req, res) => {
  try {
    const { wallet, action, encrypted_position, max_detectives = 3 } = req.body;
    if (action !== 'create_game') {
      return res.status(400).json({ error: 'action must be "create_game"' });
    }
    if (!wallet || !encrypted_position) {
      return res.status(400).json({ error: 'Missing required fields: wallet, action, encrypted_position' });
    }

    const walletStr = parseWallet(wallet).toString();
    const intentId = generateIntentId();
    const timestamp = Date.now();
    const message = buildIntentMessage('Create game', walletStr, intentId, timestamp);

    intents.set(intentId, {
      action: 'create_game',
      wallet: walletStr,
      encrypted_position: Array.isArray(encrypted_position) ? encrypted_position.slice(0, 32) : undefined,
      max_detectives,
      message,
      createdAt: timestamp,
    });

    res.json({ intent_id: intentId, message });
  } catch (error) {
    console.error('Error creating intent:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/move/intent — get message to sign (move_mrx | move_detective)
app.post('/api/game/move/intent', (req, res) => {
  try {
    const { wallet, action, game_pda } = req.body;
    if (action !== 'move_mrx' && action !== 'move_detective') {
      return res.status(400).json({ error: 'action must be "move_mrx" or "move_detective"' });
    }
    if (!wallet || !game_pda) {
      return res.status(400).json({ error: 'Missing required fields: wallet, action, game_pda' });
    }

    const walletStr = parseWallet(wallet).toString();
    const intentId = generateIntentId();
    const timestamp = Date.now();
    const actionLabel = action === 'move_mrx' ? 'Move Mr. X' : 'Move detective';
    const message = buildIntentMessage(actionLabel, walletStr, intentId, timestamp);

    const extra = { game_pda };
    if (action === 'move_mrx') {
      if (req.body.encrypted_position === undefined || req.body.transport === undefined) {
        return res.status(400).json({ error: 'move_mrx requires encrypted_position, transport' });
      }
      extra.encrypted_position = req.body.encrypted_position.slice(0, 32);
      extra.transport = req.body.transport;
    } else {
      if (req.body.detective_index === undefined || req.body.new_position === undefined || req.body.transport === undefined) {
        return res.status(400).json({ error: 'move_detective requires detective_index, new_position, transport' });
      }
      extra.detective_index = req.body.detective_index;
      extra.new_position = req.body.new_position;
      extra.transport = req.body.transport;
    }

    intents.set(intentId, {
      action,
      wallet: walletStr,
      ...extra,
      message,
      createdAt: timestamp,
    });

    res.json({ intent_id: intentId, message });
  } catch (error) {
    console.error('Error creating move intent:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/create
app.post('/api/game/create', async (req, res) => {
  try {
    const { wallet, intent_id, signature, encrypted_position, max_detectives = 3, max_rounds = 24, use_server_keypair } = req.body;
    const useServer = use_server_keypair === true;
    const intentFlow = Boolean(intent_id && signature);

    if (intentFlow) {
      // Sign-intent flow: verify signature, then create with server signing
      if (!wallet || !encrypted_position) {
        return res.status(400).json({ error: 'Missing required fields: wallet, intent_id, signature, encrypted_position' });
      }
      const intent = getAndConsumeIntent(intent_id);
      if (!intent || intent.action !== 'create_game') {
        return res.status(400).json({ error: 'Invalid or expired intent_id' });
      }
      const pubkey = parseWallet(wallet);
      if (intent.wallet !== pubkey.toString()) {
        return res.status(400).json({ error: 'Wallet does not match intent' });
      }
      if (!verifyIntentSignature(intent.message, signature, pubkey)) {
        return res.status(401).json({ error: 'Invalid signature' });
      }

      const mrX = pubkey;
      const gameId = Date.now();
      const gameStatePDA = getGameStatePDA(mrX, gameId);
      const encryptedPos = new Uint8Array(32);
      encrypted_position.slice(0, 32).forEach((byte, i) => { encryptedPos[i] = byte; });

      await program.methods
        .createGame(new BN(gameId), Array.from(encryptedPos), max_detectives, 3, max_rounds)
        .accounts({ gameState: gameStatePDA, mrX, systemProgram: SystemProgram.programId })
        .signers([serverWallet.payer])
        .rpc();

      return res.json({ game_id: gameId.toString(), game_pda: gameStatePDA.toString() });
    }

    if (!useServer && !wallet) {
      return res.status(400).json({ error: 'Missing required fields: wallet or use_server_keypair: true' });
    }
    if (!encrypted_position) {
      return res.status(400).json({ error: 'Missing required field: encrypted_position' });
    }

    const mrX = useServer ? serverWallet.publicKey : parseWallet(wallet);
    const gameId = Date.now();
    const gameStatePDA = getGameStatePDA(mrX, gameId);

    const encryptedPos = new Uint8Array(32);
    encrypted_position.slice(0, 32).forEach((byte, i) => {
      encryptedPos[i] = byte;
    });

    const tx = await program.methods
      .createGame(
        new BN(gameId),
        Array.from(encryptedPos),
        max_detectives,
        3,
        max_rounds
      )
      .accounts({
        gameState: gameStatePDA,
        mrX,
        systemProgram: SystemProgram.programId,
      })
      .signers([serverWallet.payer])
      .rpc();

    res.json({
      game_id: gameId.toString(),
      game_pda: gameStatePDA.toString(),
      transaction: tx,
      ...(useServer && { wallet_used: SERVER_WALLET_PUBKEY }),
    });
  } catch (error) {
    console.error('Error creating game:', error);
    res.status(500).json({ error: error.message });
  }
});

// RPC options
const RPC_OPTS = { skipPreflight: true, maxRetries: 5, commitment: 'confirmed', preflightCommitment: 'confirmed' };

/** Raw fetch blockhash from an RPC URL (works when Connection fails). */
async function fetchBlockhash(rpcUrl) {
  const controller = new AbortController();
  const to = setTimeout(() => controller.abort(), RPC_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestBlockhash',
        params: [{ commitment: 'confirmed' }],
      }),
      signal: controller.signal,
    });
    const json = await res.json();
    return json?.result?.value?.blockhash || json?.result?.blockhash;
  } finally {
    clearTimeout(to);
  }
}

/** RPCs to try when primary fails (only when RPC_URL not explicitly set). */
function getRpcListToTry() {
  if (process.env.RPC_URL) return [process.env.RPC_URL];
  const list = CLUSTER === 'devnet' ? [...DEVNET_RPC_LIST] : [RPC_URL];
  if (CLUSTER === 'devnet') list.push('http://127.0.0.1:8899');
  return list;
}

/** Build legacy tx from instruction; try multiple RPCs if primary fails. */
async function sendCreateGameTx(ix, keypair) {
  const rpcList = getRpcListToTry();
  let lastErr;
  for (const rpcUrl of rpcList) {
    try {
      let blockhash = await fetchBlockhash(rpcUrl);
      if (!blockhash) {
        try {
          const r = await (new Connection(rpcUrl, 'confirmed')).getLatestBlockhash('confirmed');
          blockhash = r.blockhash;
        } catch (_) {}
      }
      if (!blockhash) continue;

      const tx = new Transaction();
      tx.feePayer = keypair.publicKey;
      tx.recentBlockhash = blockhash;
      tx.add(ix);
      tx.partialSign(keypair);
      const serialized = tx.serialize();

      const conn = new Connection(rpcUrl, 'confirmed');
      const sig = await sendAndConfirmRawTransaction(conn, serialized, {
        skipPreflight: true,
        maxRetries: 5,
        commitment: 'confirmed',
        preflightCommitment: 'confirmed',
      });
      return sig;
    } catch (e) {
      lastErr = e;
      if (rpcList.length > 1) console.warn(`RPC ${rpcUrl} failed:`, e?.message || e);
    }
  }
  const msg = lastErr?.message || String(lastErr);
  throw new Error(`All ${rpcList.length} RPCs failed. Last: ${msg}. Try: RPC_URL=https://api.devnet.solana.com npm run dev`);
}

// POST /api/game/create-test — TEST MODE: server signs, server wallet is Mr. X. No intent/signature.
// Accepts either encrypted_position (array) or position (1-199) — if position, we encrypt server-side.
app.post('/api/game/create-test', async (req, res) => {
  try {
    console.log('[create-test] body keys:', Object.keys(req.body || {}), 'position:', req.body?.position, 'encrypted_position type:', Array.isArray(req.body?.encrypted_position) ? 'array len=' + req.body.encrypted_position?.length : typeof req.body?.encrypted_position);
    const { encrypted_position, position, max_detectives = 3, rounds_between_reveals = 5, max_rounds = 24, game_id: bodyGameId } = req.body;
    let encryptedPos;
    if (position !== undefined && position !== null) {
      const pos = Math.max(1, Math.min(199, Number(position)));
      try {
        const encHex = await encryptValue(pos);
        const buf = Buffer.from(encHex, 'hex');
        encryptedPos = new Uint8Array(32);
        encryptedPos.set(buf.subarray(0, Math.min(32, buf.length)), 0);
      } catch (e) {
        console.error('Server-side encrypt failed, using placeholder:', e?.message);
        encryptedPos = new Uint8Array(32);
        encryptedPos[0] = pos;
      }
    } else if (Array.isArray(encrypted_position) && encrypted_position.length > 0) {
      encryptedPos = new Uint8Array(32);
      encrypted_position.slice(0, 32).forEach((byte, i) => {
        encryptedPos[i] = Number(byte) & 0xff;
      });
    } else {
      return res.status(400).json({ error: 'Missing required field: encrypted_position or position' });
    }

    const mrX = serverWallet.publicKey;
    const gameId = bodyGameId != null ? Number(bodyGameId) : Date.now();
    if (!Number.isFinite(gameId) || gameId < 0) {
      return res.status(400).json({ error: 'game_id must be a non-negative number' });
    }
    const gameStatePDA = getGameStatePDA(mrX, gameId);
    console.log('[create-test] gameId:', gameId, 'mrX:', mrX.toString().slice(0, 8) + '...', 'gameStatePDA:', gameStatePDA.toString().slice(0, 12) + '...', 'encryptedPos[0:5]:', Array.from(encryptedPos).slice(0, 5));

    let txSig;
    let lastErr;
    try {
      const ix = await program.methods
        .createGame(new BN(gameId), Array.from(encryptedPos), max_detectives, Math.min(5, Math.max(1, Number(rounds_between_reveals) || 5)), max_rounds)
        .accounts({ gameState: gameStatePDA, mrX, systemProgram: SystemProgram.programId })
        .instruction();
      console.log('[create-test] ix programId:', ix.programId.toString(), 'keys:', ix.keys.length, 'data len:', ix.data?.length);
      const tx = new Transaction();
      tx.add(ix);
      tx.feePayer = mrX;
      tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;
      const signedTx = await serverWallet.signTransaction(tx);
      const serialized = signedTx.serialize({ requireAllSignatures: false });
      console.log('[create-test] tx serialized size:', serialized.length, 'first byte (0=legacy):', serialized[0]);
      txSig = await sendAndConfirmRawTransaction(connection, serialized, RPC_OPTS);
    } catch (e) {
      lastErr = e;
      console.error('[create-test] RPC failed:', 'err:', e?.message);
      if (e?.getLogs && typeof e.getLogs === 'function') {
        try {
          const logs = await e.getLogs(connection);
          if (logs?.length) console.error('[create-test] getLogs:', logs.slice(-15).join('\n'));
        } catch (logErr) {
          console.error('[create-test] getLogs failed:', logErr?.message);
        }
      }
    }
    if (!txSig) {
      console.error('create-test error:', lastErr?.message ?? lastErr);
      if (/sanitize|sanitise/i.test(String(lastErr?.message ?? ''))) {
        console.error('Try: RPC_URL=https://api.devnet.solana.com npm run dev');
      }
      throw lastErr;
    }

    res.json({
      game_id: gameId.toString(),
      game_pda: gameStatePDA.toString(),
      transaction: txSig,
      wallet_used: SERVER_WALLET_PUBKEY,
    });
  } catch (error) {
    console.error('Error creating game (test):', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/join-test — TEST MODE: server signs, server wallet is detective
app.post('/api/game/join-test', async (req, res) => {
  try {
    const { game_pda, starting_position } = req.body;
    if (!game_pda || starting_position === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, starting_position' });
    }

    const detective = serverWallet.publicKey;
    const gameStatePDA = new PublicKey(game_pda);

    const gameState = await program.account.gameState.fetch(gameStatePDA);
    const detectiveIndex = gameState.detectiveCount + 1;

    const builder = program.methods
      .joinGame(starting_position)
      .accounts({ gameState: gameStatePDA, detective });
    let tx;
    try {
      tx = await builder.rpc(RPC_OPTS);
    } catch (e) {
      console.error('join-test error:', e?.message ?? e);
      throw e;
    }

    res.json({
      detective_index: detectiveIndex,
      transaction: tx,
      wallet_used: SERVER_WALLET_PUBKEY,
    });
  } catch (error) {
    console.error('Error joining game (test):', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/join
app.post('/api/game/join', async (req, res) => {
  try {
    const { game_pda, wallet, starting_position, use_server_keypair } = req.body;
    const useServer = use_server_keypair === true;

    if (!game_pda || starting_position === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, starting_position' });
    }
    if (!useServer && !wallet) {
      return res.status(400).json({ error: 'Missing required fields: wallet or use_server_keypair: true' });
    }

    const detective = useServer ? serverWallet.publicKey : parseWallet(wallet);
    const gameStatePDA = new PublicKey(game_pda);

    const gameState = await program.account.gameState.fetch(gameStatePDA);
    const detectiveIndex = gameState.detectiveCount + 1;

    const tx = await program.methods
      .joinGame(starting_position)
      .accounts({
        gameState: gameStatePDA,
        detective,
      })
      .signers([serverWallet.payer])
      .rpc();

    res.json({
      detective_index: detectiveIndex,
      transaction: tx,
      ...(useServer && { wallet_used: SERVER_WALLET_PUBKEY }),
    });
  } catch (error) {
    console.error('Error joining game:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/move/mrx
app.post('/api/game/move/mrx', async (req, res) => {
  try {
    const { game_pda, wallet, encrypted_position, transport, use_server_keypair, intent_id, signature } = req.body;
    const useServer = use_server_keypair === true;
    const intentFlow = Boolean(intent_id && signature);

    if (!game_pda || !encrypted_position || transport === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, encrypted_position, transport' });
    }

    if (intentFlow) {
      if (!wallet) return res.status(400).json({ error: 'Missing required field: wallet' });
      const intent = getAndConsumeIntent(intent_id);
      if (!intent || intent.action !== 'move_mrx') {
        return res.status(400).json({ error: 'Invalid or expired intent_id' });
      }
      const pubkey = parseWallet(wallet);
      if (intent.wallet !== pubkey.toString()) {
        return res.status(400).json({ error: 'Wallet does not match intent' });
      }
      if (!verifyIntentSignature(intent.message, signature, pubkey)) {
        return res.status(401).json({ error: 'Invalid signature' });
      }

      const gameStatePDA = new PublicKey(game_pda);
      const encryptedPos = new Uint8Array(32);
      encrypted_position.slice(0, 32).forEach((byte, i) => { encryptedPos[i] = byte; });
      const transportEnum = transportToEnum(transport);

      const tx = await program.methods
        .moveMrX(Array.from(encryptedPos), transportEnum)
        .accounts({ gameState: gameStatePDA, mrX: pubkey })
        .signers([serverWallet.payer])
        .rpc();

      return res.json({ success: true, transaction: tx });
    }

    if (!useServer && !wallet) {
      return res.status(400).json({ error: 'Missing required fields: wallet or use_server_keypair: true' });
    }

    const mrX = useServer ? serverWallet.publicKey : parseWallet(wallet);
    const gameStatePDA = new PublicKey(game_pda);

    const encryptedPos = new Uint8Array(32);
    encrypted_position.slice(0, 32).forEach((byte, i) => {
      encryptedPos[i] = byte;
    });

    const transportEnum = transportToEnum(transport);

    const tx = await program.methods
      .moveMrX(Array.from(encryptedPos), transportEnum)
      .accounts({
        gameState: gameStatePDA,
        mrX,
      })
      .signers([serverWallet.payer])
      .rpc();

    res.json({
      success: true,
      transaction: tx,
      ...(useServer && { wallet_used: SERVER_WALLET_PUBKEY }),
    });
  } catch (error) {
    console.error('Error moving Mr. X:', error);
    res.status(500).json({ error: error.message, success: false });
  }
});

// POST /api/game/move/mrx-test — TEST MODE: server signs, server wallet is Mr. X
// Accepts encrypted_position (array) or position (1-199) for server-side encryption.
app.post('/api/game/move/mrx-test', async (req, res) => {
  try {
    const { game_pda, encrypted_position, position, transport } = req.body;
    let encryptedPos;
    if (position !== undefined && position !== null) {
      const pos = Math.max(1, Math.min(199, Number(position)));
      try {
        const encHex = await encryptValue(pos);
        const buf = Buffer.from(encHex, 'hex');
        encryptedPos = new Uint8Array(32);
        encryptedPos.set(buf.subarray(0, Math.min(32, buf.length)), 0);
      } catch (e) {
        encryptedPos = new Uint8Array(32);
        encryptedPos[0] = pos;
      }
    } else if (Array.isArray(encrypted_position) && encrypted_position.length > 0) {
      encryptedPos = new Uint8Array(32);
      encrypted_position.slice(0, 32).forEach((byte, i) => {
        encryptedPos[i] = Number(byte) & 0xff;
      });
    } else {
      return res.status(400).json({ error: 'Missing required fields: game_pda, encrypted_position or position, transport' });
    }
    if (!game_pda || transport === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, transport' });
    }

    const mrX = serverWallet.publicKey;
    const gameStatePDA = new PublicKey(game_pda);
    const transportEnum = transportToEnum(Number(transport));

    const ix = await program.methods
      .moveMrX(Array.from(encryptedPos), transportEnum)
      .accounts({ gameState: gameStatePDA, mrX })
      .instruction();
    const tx = new Transaction();
    tx.add(ix);
    tx.feePayer = mrX;
    tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;
    const signedTx = await serverWallet.signTransaction(tx);
    const serialized = signedTx.serialize({ requireAllSignatures: false });
    const txSig = await sendAndConfirmRawTransaction(connection, serialized, RPC_OPTS);

    res.json({
      success: true,
      transaction: txSig,
      wallet_used: SERVER_WALLET_PUBKEY,
    });
  } catch (error) {
    console.error('[mrx-test] error:', error?.message ?? error);
    res.status(500).json({ error: error?.message || 'Move Mr. X failed', success: false });
  }
});

// POST /api/game/move/detective
app.post('/api/game/move/detective', async (req, res) => {
  try {
    const { game_pda, wallet, detective_index, new_position, transport, use_server_keypair, intent_id, signature } = req.body;
    const useServer = use_server_keypair === true;
    const intentFlow = Boolean(intent_id && signature);

    if (!game_pda || detective_index === undefined || new_position === undefined || transport === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, detective_index, new_position, transport' });
    }

    if (intentFlow) {
      if (!wallet) return res.status(400).json({ error: 'Missing required field: wallet' });
      const intent = getAndConsumeIntent(intent_id);
      if (!intent || intent.action !== 'move_detective') {
        return res.status(400).json({ error: 'Invalid or expired intent_id' });
      }
      const pubkey = parseWallet(wallet);
      if (intent.wallet !== pubkey.toString()) {
        return res.status(400).json({ error: 'Wallet does not match intent' });
      }
      if (!verifyIntentSignature(intent.message, signature, pubkey)) {
        return res.status(401).json({ error: 'Invalid signature' });
      }

      const gameStatePDA = new PublicKey(game_pda);
      const transportEnum = transportToEnum(transport);

      const tx = await program.methods
        .moveDetective(detective_index, new_position, transportEnum)
        .accounts({ gameState: gameStatePDA, detective: pubkey })
        .signers([serverWallet.payer])
        .rpc();

      return res.json({ success: true, transaction: tx });
    }

    if (!useServer && !wallet) {
      return res.status(400).json({ error: 'Missing required fields: wallet or use_server_keypair: true' });
    }

    const detective = useServer ? serverWallet.publicKey : parseWallet(wallet);
    const gameStatePDA = new PublicKey(game_pda);
    const transportEnum = transportToEnum(transport);

    const tx = await program.methods
      .moveDetective(detective_index, new_position, transportEnum)
      .accounts({
        gameState: gameStatePDA,
        detective,
      })
      .signers([serverWallet.payer])
      .rpc();

    res.json({
      success: true,
      transaction: tx,
      ...(useServer && { wallet_used: SERVER_WALLET_PUBKEY }),
    });
  } catch (error) {
    console.error('Error moving detective:', error);
    res.status(500).json({ error: error.message, success: false });
  }
});

// POST /api/game/move/detective-test — TEST MODE: server signs, server wallet is detective
app.post('/api/game/move/detective-test', async (req, res) => {
  try {
    const { game_pda, detective_index, new_position, transport } = req.body;
    console.log('[detective-test] body:', { game_pda: game_pda?.slice(0, 16) + '...', detective_index, new_position, transport });
    if (!game_pda || detective_index === undefined || new_position === undefined || transport === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, detective_index, new_position, transport' });
    }

    const detective = serverWallet.publicKey;
    const gameStatePDA = new PublicKey(game_pda);
    const transportEnum = transportToEnum(Number(transport));

    // Fetch current game state for validation and logging
    let gameState;
    try {
      gameState = await program.account.gameState.fetch(gameStatePDA);
      console.log('[detective-test] game state: current_turn=', gameState.currentTurn, 'round=', gameState.round, 'status=', JSON.stringify(gameState.status), 'detective_count=', gameState.detectiveCount);
    } catch (e) {
      console.error('[detective-test] failed to fetch game state:', e?.message);
      return res.status(400).json({ error: 'Game not found or invalid game_pda' });
    }

    const detIdx = Number(detective_index);
    const newPos = Number(new_position);
    if (detIdx < 1 || detIdx > gameState.detectiveCount) {
      console.error('[detective-test] invalid detective_index:', detIdx, 'expected 1-', gameState.detectiveCount);
      return res.status(400).json({ error: `detective_index must be 1-${gameState.detectiveCount}` });
    }
    if (gameState.currentTurn !== detIdx) {
      console.error('[detective-test] wrong turn: current_turn=', gameState.currentTurn, 'but detective_index=', detIdx);
      return res.status(400).json({ error: `Not detective ${detIdx}'s turn (current_turn=${gameState.currentTurn})` });
    }
    const expectedDetective = gameState.detectives[detIdx - 1];
    if (expectedDetective && !expectedDetective.equals(detective)) {
      console.error('[detective-test] detective pubkey mismatch: expected', expectedDetective?.toString(), 'got', detective.toString());
      return res.status(400).json({ error: 'Server wallet is not the detective at this index' });
    }

    const ix = await program.methods
      .moveDetective(detIdx, newPos, transportEnum)
      .accounts({ gameState: gameStatePDA, detective })
      .instruction();
    const tx = new Transaction();
    tx.add(ix);
    tx.feePayer = detective;
    tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;
    const signedTx = await serverWallet.signTransaction(tx);
    const serialized = signedTx.serialize({ requireAllSignatures: false });
    const txSig = await sendAndConfirmRawTransaction(connection, serialized, RPC_OPTS);
    console.log('[detective-test] success:', txSig);

    res.json({
      success: true,
      transaction: txSig,
      wallet_used: SERVER_WALLET_PUBKEY,
    });
  } catch (error) {
    console.error('[detective-test] error:', error?.message ?? error);
    res.status(500).json({ error: error?.message || 'Move detective failed', success: false });
  }
});

// GET /api/game/state
app.get('/api/game/state', async (req, res) => {
  try {
    const { game_pda } = req.query;
    
    if (!game_pda) {
      return res.status(400).json({ error: 'Missing required parameter: game_pda' });
    }

    const gameStatePDA = new PublicKey(game_pda);
    const gameState = await program.account.gameState.fetch(gameStatePDA);

    // Convert status enum to number
    let statusNum = 0;
    if (gameState.status.waitingForPlayers) statusNum = 0;
    else if (gameState.status.active) statusNum = 1;
    else if (gameState.status.mrXWins) statusNum = 2;
    else if (gameState.status.detectivesWin) statusNum = 3;
    else if (gameState.status.cancelled) statusNum = 4;

    // Convert transport enum to number
    let transportNum = 0;
    if (gameState.mrXLastTransport.taxi) transportNum = 0;
    else if (gameState.mrXLastTransport.bus) transportNum = 1;
    else if (gameState.mrXLastTransport.underground) transportNum = 2;
    else if (gameState.mrXLastTransport.ferry) transportNum = 3;

    res.json({
      game_id: gameState.gameId.toNumber(),
      detective_positions: [
        gameState.detectivePositions[0] || 0,
        gameState.detectivePositions[1] || 0,
        gameState.detectivePositions[2] || 0,
      ],
      current_turn: gameState.currentTurn,
      round: gameState.round,
      status: statusNum,
      mr_x_last_transport: transportNum,
      last_revealed_position: gameState.lastRevealedPosition || 0,
      detective_count: gameState.detectiveCount,
      max_detectives: gameState.maxDetectives,
    });
  } catch (error) {
    console.error('Error fetching game state:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/game/reveal-test — TEST MODE: server signs, server wallet is Mr. X
app.post('/api/game/reveal-test', async (req, res) => {
  try {
    const { game_pda, revealed_position } = req.body;
    if (!game_pda || revealed_position === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, revealed_position' });
    }

    const mrX = serverWallet.publicKey;
    const gameStatePDA = new PublicKey(game_pda);
    const revPos = Number(revealed_position) & 0xff;

    const ix = await program.methods
      .revealMrX(revPos)
      .accounts({ gameState: gameStatePDA, mrX })
      .instruction();
    const tx = new Transaction();
    tx.add(ix);
    tx.feePayer = mrX;
    tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;
    const signedTx = await serverWallet.signTransaction(tx);
    const serialized = signedTx.serialize({ requireAllSignatures: false });
    const txSig = await sendAndConfirmRawTransaction(connection, serialized, RPC_OPTS);

    res.json({
      success: true,
      transaction: txSig,
      wallet_used: SERVER_WALLET_PUBKEY,
    });
  } catch (error) {
    console.error('[reveal-test] error:', error?.message ?? error);
    res.status(500).json({ error: error?.message || 'Reveal failed', success: false });
  }
});

// POST /api/game/reveal
app.post('/api/game/reveal', async (req, res) => {
  try {
    const { game_pda, wallet, revealed_position, use_server_keypair } = req.body;
    const useServer = use_server_keypair === true;

    if (!game_pda || revealed_position === undefined) {
      return res.status(400).json({ error: 'Missing required fields: game_pda, revealed_position' });
    }
    if (!useServer && !wallet) {
      return res.status(400).json({ error: 'Missing required fields: wallet or use_server_keypair: true' });
    }

    const mrX = useServer ? serverWallet.publicKey : parseWallet(wallet);
    const gameStatePDA = new PublicKey(game_pda);

    const tx = await program.methods
      .revealMrX(revealed_position)
      .accounts({
        gameState: gameStatePDA,
        mrX,
      })
      .signers([serverWallet.payer])
      .rpc();

    res.json({
      success: true,
      transaction: tx,
      ...(useServer && { wallet_used: SERVER_WALLET_PUBKEY }),
    });
  } catch (error) {
    console.error('Error revealing position:', error);
    res.status(500).json({ error: error.message, success: false });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    cluster: CLUSTER,
    program_id: PROGRAM_ID.toString(),
    rpc_url: RPC_URL,
    ...(TEST_MODE && { test_mode: true, server_wallet: SERVER_WALLET_PUBKEY }),
    ...(HACKATHON_DEMO && { hackathon_demo: true, allowed: [...TEST_ROUTES] }),
  });
});

app.listen(PORT, () => {
  console.log(`Scotland Yard API server running on port ${PORT}`);
  console.log(`Cluster: ${CLUSTER}`);
  console.log(`RPC URL: ${RPC_URL}`);
  console.log(`Program ID: ${PROGRAM_ID.toString()}`);
});
