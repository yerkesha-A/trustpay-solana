import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { getPdaPoolAuthority } from "@raydium-io/raydium-sdk-v2";
import { RAYDIUM_DEVNET } from "./defi";
import type { SigningWallet } from "./liquidity";
import { loadAmmMarket } from "./market";
import { ensureTestNetwork, type TestNetwork } from "./rpc";
import { validateSwapApproval, type SwapQuote } from "./swap";
import {
  vaultComputeBudget, vaultReserveAddress, vaultStrategyAddress, vaultV2Addresses,
  type VaultV2Snapshot,
} from "./vault-v2";

export async function configureVaultSwap(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork, mintA: PublicKey, pool: PublicKey,
) {
  const { pool: { state } } = await loadAmmMarket(c, pool, network);
  const mintB = state.mintA.equals(mintA) ? state.mintB : state.mintB.equals(mintA) ? state.mintA : null;
  if (!mintB) throw Error("Пул должен содержать underlying mint Vault.");
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const { vault, authority } = vaultV2Addresses(p.programId, wallet.publicKey, mintA);
  return p.methods.configureVaultSwap().accountsStrict({
    operator: wallet.publicKey, vault, authority, mintB,
    strategy: vaultStrategyAddress(p.programId, vault),
    reserveB: vaultReserveAddress(p.programId, vault, mintB),
    pool, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).preInstructions(vaultComputeBudget()).transaction();
}

export async function buildVaultSwap(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  mintA: PublicKey, snapshot: VaultV2Snapshot, quote: SwapQuote,
) {
  await ensureTestNetwork(c, network);
  validateSwapApproval(quote, wallet.publicKey);
  const { strategy, addresses } = snapshot;
  if (!strategy || !strategy.cpmmPool.equals(quote.market.pool.address)) throw Error("Выбран другой пул.");
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const { pool: { state } } = quote.market;
  const nativeOrder = state.mintA.equals(mintA);
  const aToB = quote.inputMint.equals(mintA);
  if (quote.input > (aToB ? snapshot.assets : snapshot.assetsB)) throw Error("Недостаточно средств в резерве Vault.");
  return p.methods.swapVault(aToB, new BN(quote.input.toString()), new BN(quote.minimum.toString()),
    quote.bps, new BN(Math.floor(quote.createdAt / 1000) + 30)).accountsStrict({
    operator: wallet.publicKey, mintA, mintB: strategy.mintB, ...addresses,
    strategy: vaultStrategyAddress(p.programId, addresses.vault),
    reserveB: vaultReserveAddress(p.programId, addresses.vault, strategy.mintB),
    pool: strategy.cpmmPool, ammConfig: state.configId, observation: state.observationId,
    poolA: nativeOrder ? state.vaultA : state.vaultB, poolB: nativeOrder ? state.vaultB : state.vaultA,
    poolAuthority: getPdaPoolAuthority(RAYDIUM_DEVNET).publicKey,
    raydium: RAYDIUM_DEVNET, tokenProgram: TOKEN_PROGRAM_ID,
  }).preInstructions(vaultComputeBudget()).transaction();
}
