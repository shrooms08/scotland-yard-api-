/**
 * Standalone create-game test - run with: node test-create.js
 * If this works but the API fails, the issue is server-specific.
 */
import { Connection, PublicKey, Keypair, SystemProgram, Transaction, sendAndConfirmRawTransaction } from '@solana/web3.js';
import { Program, AnchorProvider, Wallet } from '@coral-xyz/anchor';
import BN from 'bn.js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { encryptValue } from '@inco/solana-sdk/encryption';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function main() {
  const idl = JSON.parse(readFileSync(join(__dirname, 'scotland_yard_program.json'), 'utf8'));
  const kp = JSON.parse(readFileSync(join(process.env.HOME, '.config/solana/id.json'), 'utf8'));
  const wallet = new Wallet(Keypair.fromSecretKey(Uint8Array.from(kp)));
  const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
  const prog = new Program(idl, new AnchorProvider(conn, wallet, { commitment: 'confirmed' }));

  const position = 106;
  const encHex = await encryptValue(position);
  const buf = Buffer.from(encHex, 'hex');
  const encryptedPos = new Uint8Array(32);
  encryptedPos.set(buf.subarray(0, Math.min(32, buf.length)), 0);

  const mrX = wallet.publicKey;
  const gameId = Date.now();
  const [gameStatePDA] = PublicKey.findProgramAddressSync(
    [Buffer.from('game'), mrX.toBuffer(), new BN(gameId).toArrayLike(Buffer, 'le', 8)],
    prog.programId
  );

  console.log('gameId:', gameId, 'encryptedPos[0:5]:', Array.from(encryptedPos).slice(0, 5));
  const ix = await prog.methods
    .createGame(new BN(gameId), Array.from(encryptedPos), 2, 3, 24)
    .accounts({ gameState: gameStatePDA, mrX, systemProgram: SystemProgram.programId })
    .instruction();
  console.log('ix keys:', ix.keys.length, 'data len:', ix.data?.length);

  const tx = new Transaction();
  tx.add(ix);
  tx.feePayer = mrX;
  tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
  const signed = await wallet.signTransaction(tx);
  const serialized = signed.serialize({ requireAllSignatures: false });
  console.log('serialized size:', serialized.length, 'first byte:', serialized[0]);

  const sig = await sendAndConfirmRawTransaction(conn, serialized, { skipPreflight: true });
  console.log('SUCCESS:', sig);
}

main().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
