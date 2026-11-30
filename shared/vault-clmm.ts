import { Buffer } from "buffer";
import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  getPdaExBitmapAccount, getPdaMetadataKey, getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress, getPdaTickArrayAddress, TickArrayUtil,
} from "@raydium-io/raydium-sdk-v2";
import type { SigningWallet } from "./liquidity";
import { CLMM_DEVNET } from "./market";
import { loadPosition, positionMarket, validatePositionQuote, type PositionQuote } from "./positions";
import { ensureTestNetwork, type TestNetwork } from "./rpc";
import {
  vaultClmmAddress, vaultComputeBudget, vaultReserveAddress, vaultStrategyAddress,
  type VaultV2Snapshot,
} from "./vault-v2";

const metadataProgram = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const bn = (value: number | bigint) => new BN(value.toString());

export async function configureVaultClmm(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  snapshot: VaultV2Snapshot, pool: PublicKey,
) {
  await positionMarket(c, pool, network);
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const { vault } = snapshot.addresses;
  return p.methods.configureVaultClmm().accountsStrict({
    operator: wallet.publicKey, vault, pool,
    strategy: vaultStrategyAddress(p.programId, vault), clmm: vaultClmmAddress(p.programId, vault),
    systemProgram: SystemProgram.programId,
  }).preInstructions(vaultComputeBudget()).transaction();
}

export async function buildVaultClmmPosition(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  mintA: PublicKey, snapshot: VaultV2Snapshot, quote: PositionQuote, rentLamports = 0n,
) {
  await ensureTestNetwork(c, network);
  const { addresses, strategy, clmm } = snapshot;
  if (!strategy || !clmm || !quote.pool.equals(clmm.pool)) throw Error("Настройте пару и CLMM-пул Vault.");
  validatePositionQuote(quote, addresses.authority);
  if (Boolean(quote.position) !== snapshot.positionOpen ||
      (quote.position && !quote.position.equals(clmm.nftMint)))
    throw Error("Позиция Vault изменилась.");
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const pool = clmm.pool;
  const market = await positionMarket(c, pool, network);
  const { tickSpacing, vaultA, vaultB } = market.state;
  const tickLowerStart = TickArrayUtil.getTickArrayStartIndex(quote.tickLower, tickSpacing);
  const tickUpperStart = TickArrayUtil.getTickArrayStartIndex(quote.tickUpper, tickSpacing);
  const base = {
    ...addresses, operator: wallet.publicKey, mintA, mintB: strategy.mintB, pool,
    strategy: vaultStrategyAddress(p.programId, addresses.vault),
    clmm: vaultClmmAddress(p.programId, addresses.vault),
    reserveB: vaultReserveAddress(p.programId, addresses.vault, strategy.mintB),
    pool0: vaultA, pool1: vaultB,
    lowerArray: getPdaTickArrayAddress(CLMM_DEVNET, pool, tickLowerStart).publicKey,
    upperArray: getPdaTickArrayAddress(CLMM_DEVNET, pool, tickUpperStart).publicKey,
    protocolPosition: getPdaProtocolPositionAddress(CLMM_DEVNET, pool, quote.tickLower, quote.tickUpper).publicKey,
    bitmap: getPdaExBitmapAccount(CLMM_DEVNET, pool).publicKey,
    raydium: CLMM_DEVNET, tokenProgram: TOKEN_PROGRAM_ID, tokenProgram2022: TOKEN_2022_PROGRAM_ID,
  };
  const limitA = market.state.mintA.equals(mintA) ? quote.limitA : quote.limitB;
  const limitB = market.state.mintA.equals(mintA) ? quote.limitB : quote.limitA;
  const deadline = bn(Math.floor(quote.createdAt / 1000) + 30);
  const prepare = vaultComputeBudget(900_000);
  if (quote.position) {
    const nft = quote.position;
    const tx = await p.methods.updateVaultPosition(
      quote.kind === "add", bn(quote.liquidity), bn(limitA), bn(limitB), deadline,
    ).accountsStrict({
      base, nftAccount: getAssociatedTokenAddressSync(nft, addresses.authority, true),
      personalPosition: getPdaPersonalPositionAddress(CLMM_DEVNET, nft).publicKey, memoProgram,
    }).preInstructions(prepare).transaction();
    return { tx, nft };
  }
  const [nft] = PublicKey.findProgramAddressSync([
    Buffer.from("vault_nft"), addresses.vault.toBuffer(), clmm.nextPosition.toArrayLike(Buffer, "le", 8),
  ], p.programId);
  if (rentLamports > 0n) prepare.push(SystemProgram.transfer({
    fromPubkey: wallet.publicKey, toPubkey: addresses.authority, lamports: rentLamports,
  }));
  const tx = await p.methods.openVaultPosition(
    quote.tickLower, quote.tickUpper, bn(quote.liquidity), bn(limitA), bn(limitB), deadline,
  ).accountsStrict({
    base, nftMint: nft, nftAccount: getAssociatedTokenAddressSync(nft, addresses.authority, true),
    personalPosition: getPdaPersonalPositionAddress(CLMM_DEVNET, nft).publicKey,
    metadata: getPdaMetadataKey(nft).publicKey, rent: SYSVAR_RENT_PUBKEY,
    systemProgram: SystemProgram.programId, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, metadataProgram,
  }).preInstructions(prepare).transaction();
  return { tx, nft };
}

export async function buildCloseVaultClmm(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork, snapshot: VaultV2Snapshot,
) {
  const { clmm, addresses } = snapshot;
  if (!clmm || !snapshot.positionOpen) throw Error("У Vault нет позиции.");
  const position = await loadPosition(c, addresses.authority, clmm.nftMint, network);
  if (!position.state.liquidity.isZero()) throw Error("Сначала выведите всю ликвидность позиции.");
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  return p.methods.closeVaultPosition().accountsStrict({
    operator: wallet.publicKey, vault: addresses.vault, authority: addresses.authority,
    clmm: vaultClmmAddress(p.programId, addresses.vault), nftMint: clmm.nftMint,
    nftAccount: getAssociatedTokenAddressSync(clmm.nftMint, addresses.authority, true),
    personalPosition: position.address,
    raydium: CLMM_DEVNET, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).preInstructions(vaultComputeBudget()).transaction();
}
