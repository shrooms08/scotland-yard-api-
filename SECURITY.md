# Security Notes for Scotland Yard API

## Current Implementation

The API server currently uses a **server-side wallet** to sign all transactions. This is **NOT secure for production** and is only suitable for:
- Development/testing
- Demo purposes
- Single-user scenarios

## Why This Is a Problem

In Solana, transactions must be signed by the account that owns the wallet. The current implementation signs all transactions with the server's wallet, which means:
- The server wallet must be the same as the user's wallet (not realistic)
- OR users must trust the server with their private keys (very insecure)

## Production Solutions

### Option 1: Client-Side Signing (Recommended)

Have the client sign transactions:

1. **Server creates unsigned transaction**
2. **Client signs with their wallet**
3. **Client submits to Solana**

This requires:
- Solana wallet integration in Godot (via HTTP requests to wallet service)
- Or a wallet adapter service

### Option 2: Wallet Service/Proxy

Use a wallet service that:
- Stores encrypted user wallets
- Signs transactions on behalf of users
- Requires authentication

### Option 3: Transaction Builder API

Return transaction instructions instead of executing:

```javascript
// Return unsigned transaction
const tx = await program.methods.createGame(...).transaction();
res.json({
  transaction: tx.serialize({ requireAllSignatures: false }),
  // Client signs and submits
});
```

## Recommended Approach for Godot

For a Godot client, the best approach is:

1. **Godot client connects to Solana wallet** (Phantom, Solflare, etc.)
2. **API returns transaction instructions**
3. **Godot client signs and submits**

Or use a wallet adapter service that handles signing server-side with proper authentication.

## Authentication

Add proper authentication:
- JWT tokens
- Wallet signature verification
- Rate limiting
- Input validation

## Next Steps

1. Implement wallet signature verification
2. Return unsigned transactions for client-side signing
3. Add authentication middleware
4. Add rate limiting
5. Add input validation and sanitization
