import { Buffer } from "buffer";
import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { AddressLookupTableProgram, Connection, PACKET_DATA_SIZE, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  getPdaExBitmapAccount, getPdaMetadataKey, getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress, getPdaTickArrayAddress, TickArrayUtil,
} from "@raydium-io/raydium-sdk-v2";
import type { SigningWallet } from "./liquidity";
import { CLMM_DEVNET, type ClmmMarket } from "./market";
import { loadPosition, positionMarket, validatePositionQuote, type PositionQuote } from "./positions";
import { ensureTestNetwork, rpcRetry, type TestNetwork } from "./rpc";
import {
  vaultClmmAddress, vaultComputeBudget, vaultReserveAddress, vaultStrategyAddress,
  type VaultV2Snapshot,
} from "./vault-v2";

const metadataProgram = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const bn = (value: number | bigint) => new BN(value.toString());

const rentPrograms = {
  rent: SYSVAR_RENT_PUBKEY,
  systemProgram: SystemProgram.programId,
  associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
  metadataProgram,
};

function positionMint(program: PublicKey, vault: PublicKey, nonce: BN) {
  return PublicKey.findProgramAddressSync([
    Buffer.from("vault_nft"), vault.toBuffer(), nonce.toArrayLike(Buffer, "le", 8),
  ], program)[0];
}

function tickAccounts(market: ClmmMarket, lower: number, upper: number) {
  const { address: pool, state: { tickSpacing } } = market;
  const array = (tick: number) => getPdaTickArrayAddress(CLMM_DEVNET, pool,
    TickArrayUtil.getTickArrayStartIndex(tick, tickSpacing)).publicKey;
  return { lowerArray: array(lower), upperArray: array(upper),
    protocolPosition: getPdaProtocolPositionAddress(CLMM_DEVNET, pool, lower, upper).publicKey };
}

function clmmAccounts(
  program: PublicKey, operator: PublicKey, mintA: PublicKey, mintB: PublicKey,
  addresses: VaultV2Snapshot["addresses"], market: ClmmMarket,
) {
  const pool = market.address;
  return {
    ...addresses, operator, mintA, mintB, pool,
    strategy: vaultStrategyAddress(program, addresses.vault),
    clmm: vaultClmmAddress(program, addresses.vault),
    reserveB: vaultReserveAddress(program, addresses.vault, mintB),
    pool0: market.state.vaultA, pool1: market.state.vaultB,
    bitmap: getPdaExBitmapAccount(CLMM_DEVNET, pool).publicKey,
    raydium: CLMM_DEVNET, tokenProgram: TOKEN_PROGRAM_ID, tokenProgram2022: TOKEN_2022_PROGRAM_ID,
  };
}

function positionAccounts(
  program: PublicKey, operator: PublicKey, mintA: PublicKey, mintB: PublicKey,
  addresses: VaultV2Snapshot["addresses"], market: ClmmMarket, lower: number, upper: number,
) {
  return { ...clmmAccounts(program, operator, mintA, mintB, addresses, market), ...tickAccounts(market, lower, upper) };
}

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
  const market = await positionMarket(c, clmm.pool, network);
  const base = positionAccounts(p.programId, wallet.publicKey, mintA, strategy.mintB,
    addresses, market, quote.tickLower, quote.tickUpper);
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
  const nft = positionMint(p.programId, addresses.vault, clmm.nextPosition);
  if (rentLamports > 0n) prepare.push(SystemProgram.transfer({
    fromPubkey: wallet.publicKey, toPubkey: addresses.authority, lamports: rentLamports,
  }));
  const tx = await p.methods.openVaultPosition(
    quote.tickLower, quote.tickUpper, bn(quote.liquidity), bn(limitA), bn(limitB), deadline,
  ).accountsStrict({
    base, nftMint: nft, nftAccount: getAssociatedTokenAddressSync(nft, addresses.authority, true),
    personalPosition: getPdaPersonalPositionAddress(CLMM_DEVNET, nft).publicKey,
    metadata: getPdaMetadataKey(nft).publicKey, ...rentPrograms,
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

export const REBALANCE_COMPUTE_LIMIT = 1_400_000;
const MAX_LOCKED_ACCOUNTS = 64;

export async function prepareVaultClmmLookup(
  c: Connection, operator: PublicKey, idl: Idl, network: TestNetwork,
  mintA: PublicKey, snapshot: VaultV2Snapshot,
) {
  const { clmm, strategy, addresses } = snapshot;
  if (!clmm || !strategy) throw Error("Подключите CLMM-пул Vault.");
  const market = await positionMarket(c, clmm.pool, network);
  const { operator: signer, ...fixed } = clmmAccounts(
    new PublicKey(idl.address), operator, mintA, strategy.mintB, addresses, market,
  );
  const recentSlot = await rpcRetry(() => c.getSlot("finalized"));
  const [create, address] = AddressLookupTableProgram.createLookupTable({
    authority: signer, payer: signer, recentSlot,
  });
  const extend = AddressLookupTableProgram.extendLookupTable({
    lookupTable: address, authority: signer, payer: signer,
    addresses: Object.values({ ...fixed, ...rentPrograms, memoProgram }),
  });
  return { address, tx: new Transaction().add(create, extend) };
}

export async function buildVaultRebalance(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  mintA: PublicKey, snapshot: VaultV2Snapshot, exit: PositionQuote, enter: PositionQuote,
  lookupAddress: PublicKey, rentLamports = 0n,
) {
  await ensureTestNetwork(c, network);
  const { clmm, strategy, addresses } = snapshot;
  if (!clmm || !strategy || !snapshot.positionOpen ||
      exit.kind !== "remove" || !exit.position?.equals(clmm.nftMint) || exit.liquidity <= 0n ||
      enter.kind !== "add" || enter.position || enter.liquidity <= 0n ||
      !exit.pool.equals(clmm.pool) || !enter.pool.equals(clmm.pool) ||
      (exit.tickLower === enter.tickLower && exit.tickUpper === enter.tickUpper))
    throw Error("Выберите новый диапазон для текущей CLMM-позиции.");
  const { vault, authority } = addresses;
  const [market, position, { value: table }] = await Promise.all([
    positionMarket(c, clmm.pool, network),
    loadPosition(c, authority, clmm.nftMint, network),
    rpcRetry(() => c.getAddressLookupTable(lookupAddress, { commitment: "confirmed" })),
  ]);
  if (!table?.isActive()) throw Error("Подготовьте активную таблицу адресов для ребалансировки.");
  if (await rpcRetry(() => c.getSlot("confirmed")) <= table.state.lastExtendedSlot)
    throw Error("Таблица адресов станет доступна в следующем слоте.");
  if (position.state.liquidity.toString() !== exit.liquidity.toString() ||
      position.state.tickLower !== exit.tickLower || position.state.tickUpper !== exit.tickUpper)
    throw Error("Ликвидность позиции изменилась. Рассчитайте заново.");
  validatePositionQuote(exit, authority);
  validatePositionQuote(enter, authority);
  const native = market.state.mintA.equals(mintA);
  const [minA, minB] = native ? [exit.limitA, exit.limitB] : [exit.limitB, exit.limitA];
  const [maxA, maxB] = native ? [enter.limitA, enter.limitB] : [enter.limitB, enter.limitA];
  if (maxA > snapshot.assets + minA || maxB > snapshot.assetsB + minB)
    throw Error("Бюджет нового диапазона превышает резервы с учётом минимального вывода.");
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const nft = positionMint(p.programId, vault, clmm.nextPosition);
  const newTicks = tickAccounts(market, enter.tickLower, enter.tickUpper);
  const ix = await p.methods.rebalance({
    lower: enter.tickLower, upper: enter.tickUpper, oldLiquidity: bn(exit.liquidity),
    liquidity: bn(enter.liquidity), minA: bn(minA), minB: bn(minB), maxA: bn(maxA), maxB: bn(maxB),
    deadline: bn(Math.floor(Math.min(exit.createdAt, enter.createdAt) / 1000) + 30),
  }).accountsStrict({
    base: positionAccounts(p.programId, wallet.publicKey, mintA, strategy.mintB, addresses, market, exit.tickLower, exit.tickUpper),
    oldNftMint: clmm.nftMint,
    oldNftAccount: getAssociatedTokenAddressSync(clmm.nftMint, authority, true),
    oldPosition: position.address,
    nftMint: nft,
    nftAccount: getAssociatedTokenAddressSync(nft, authority, true),
    personalPosition: getPdaPersonalPositionAddress(CLMM_DEVNET, nft).publicKey,
    newLowerArray: newTicks.lowerArray, newUpperArray: newTicks.upperArray, newProtocolPosition: newTicks.protocolPosition,
    metadata: getPdaMetadataKey(nft).publicKey, ...rentPrograms, memoProgram,
  }).instruction();
  const instructions = [...vaultComputeBudget(REBALANCE_COMPUTE_LIMIT)];
  if (rentLamports > 0n) instructions.push(SystemProgram.transfer({
    fromPubkey: wallet.publicKey, toPubkey: authority, lamports: rentLamports,
  }));
  instructions.push(ix);
  const block = await rpcRetry(() => c.getLatestBlockhash("confirmed"));
  const message = new TransactionMessage({
    payerKey: wallet.publicKey, recentBlockhash: block.blockhash, instructions,
  }).compileToV0Message([table]);
  const accounts = message.getAccountKeys({addressLookupTableAccounts: [table]}).length;
  if (accounts > MAX_LOCKED_ACCOUNTS || !message.addressTableLookups.length)
    throw Error("Таблица адресов не подходит для этой транзакции.");
  const tx = new VersionedTransaction(message);
  let bytes: number;
  try { bytes = tx.serialize().length; }
  catch { throw Error("Транзакция не помещается в лимит Solana. Подготовьте таблицу адресов Vault."); }
  if (bytes > PACKET_DATA_SIZE) throw Error("Транзакция превышает лимит 1 232 байта.");
  return { tx, nft, bytes, accounts };
}
