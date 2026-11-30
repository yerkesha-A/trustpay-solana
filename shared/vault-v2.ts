import { Buffer } from "buffer";
import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID, unpackAccount, unpackMint,
} from "@solana/spl-token";
import type { SigningWallet } from "./liquidity";
import { ensureTestNetwork, rpcRetry, type TestNetwork } from "./rpc";

export function vaultV2Addresses(programId: PublicKey, operator: PublicKey, mint: PublicKey) {
  const pda = (...seeds: (string | PublicKey)[]) => PublicKey.findProgramAddressSync(
    seeds.map(seed => typeof seed === "string" ? Buffer.from(seed) : seed.toBuffer()), programId,
  )[0];
  const vault = pda("liquidity_v2", operator, mint);
  return {
    vault, authority: pda("vault_authority", vault), shareMint: pda("vault_shares", vault),
    reserveA: pda("vault_reserve", vault, mint),
  };
}

export function userCardAddress(programId: PublicKey, vault: PublicKey, owner: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user_card"), vault.toBuffer(), owner.toBuffer()], programId,
  )[0];
}

export function vaultStrategyAddress(programId: PublicKey, vault: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("vault_strategy"), vault.toBuffer()], programId)[0];
}

export function vaultClmmAddress(programId: PublicKey, vault: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("vault_clmm"), vault.toBuffer()], programId)[0];
}

export function vaultReserveAddress(programId: PublicKey, vault: PublicKey, mint: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("vault_reserve"), vault.toBuffer(), mint.toBuffer()], programId)[0];
}

export function vaultComputeBudget(units = 300_000) {
  return [ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 })];
}

type VaultState = { operator: PublicKey; mintA: PublicKey; accountedA: BN; accountedB: BN; positionOpen: boolean };
type Clmm = { vault: PublicKey; pool: PublicKey; nftMint: PublicKey; nextPosition: BN };
type Strategy = { vault: PublicKey; mintB: PublicKey; cpmmPool: PublicKey };
type UserCard = { vault: PublicKey; owner: PublicKey; depositedA: BN; withdrawnA: BN; withdrawnB: BN; mintedShares: BN; burnedShares: BN };
export type VaultV2Snapshot = {
  addresses: ReturnType<typeof vaultV2Addresses>;
  userCard: PublicKey;
  card: UserCard | null;
  assets: bigint;
  assetsB: bigint;
  clmm: Clmm | null;
  positionOpen: boolean;
  strategy: (Strategy & { decimalsB: number }) | null;
  supply: bigint;
  tokens: bigint;
  shares: bigint;
  decimals: number;
};

export async function loadVaultV2(
  c: Connection, p: Program, operator: PublicKey, mint: PublicKey, owner: PublicKey,
): Promise<VaultV2Snapshot | null> {
  const addresses = vaultV2Addresses(p.programId, operator, mint);
  const userCard = userCardAddress(p.programId, addresses.vault, owner);
  const userTokens = getAssociatedTokenAddressSync(mint, owner);
  const userShares = getAssociatedTokenAddressSync(addresses.shareMint, owner);
  const strategyKey = vaultStrategyAddress(p.programId, addresses.vault);
  const [vaultInfo, reserveInfo, sharesInfo, cardInfo, tokensInfo, userSharesInfo, strategyInfo, clmmInfo] =
    await rpcRetry(() => c.getMultipleAccountsInfo([
      addresses.vault, addresses.reserveA, addresses.shareMint, userCard, userTokens, userShares, strategyKey, vaultClmmAddress(p.programId, addresses.vault),
    ]));
  if (!vaultInfo) return null;
  if (!vaultInfo.owner.equals(p.programId) || (cardInfo && !cardInfo.owner.equals(p.programId)))
    throw Error("Некорректный владелец Vault V2 или UserCard.");
  const vault = p.coder.accounts.decode<VaultState>("vaultV2", vaultInfo.data);
  const card = cardInfo ? p.coder.accounts.decode<UserCard>("userCard", cardInfo.data) : null;
  const reserve = unpackAccount(addresses.reserveA, reserveInfo);
  const shareMint = unpackMint(addresses.shareMint, sharesInfo);
  const assets = BigInt(vault.accountedA.toString());
  if (!vault.operator.equals(operator) || !vault.mintA.equals(mint) ||
      !reserve.owner.equals(addresses.authority) || !reserve.mint.equals(mint) ||
      !shareMint.mintAuthority?.equals(addresses.authority) || reserve.amount < assets ||
      (card && (!card.vault.equals(addresses.vault) || !card.owner.equals(owner))))
    throw Error("Некорректная конфигурация Vault V2.");
  const assetsB = BigInt(vault.accountedB.toString());
  let strategy: VaultV2Snapshot["strategy"] = null;
  if (strategyInfo) {
    if (!strategyInfo.owner.equals(p.programId)) throw Error("Неизвестный владелец стратегии.");
    const state = p.coder.accounts.decode<Strategy>("vaultStrategy", strategyInfo.data);
    const reserveB = vaultReserveAddress(p.programId, addresses.vault, state.mintB);
    const [mintInfo, reserveInfo] = await rpcRetry(() => c.getMultipleAccountsInfo([state.mintB, reserveB]));
    const token = unpackAccount(reserveB, reserveInfo);
    if (!state.vault.equals(addresses.vault) || state.mintB.equals(mint) ||
        !token.owner.equals(addresses.authority) || !token.mint.equals(state.mintB) || token.amount < assetsB)
      throw Error("Некорректный резерв B.");
    strategy = { ...state, decimalsB: unpackMint(state.mintB, mintInfo).decimals };
  } else if (assetsB !== 0n) throw Error("Отсутствует стратегия Vault.");
  if (clmmInfo && !clmmInfo.owner.equals(p.programId)) throw Error("Некорректный владелец CLMM Vault.");
  const clmm = clmmInfo ? p.coder.accounts.decode<Clmm>("vaultClmm", clmmInfo.data) : null;
  if ((clmm && !clmm.vault.equals(addresses.vault))
      || Boolean(clmm && !clmm.nftMint.equals(PublicKey.default)) !== vault.positionOpen)
    throw Error("Некорректное состояние позиции CLMM.");
  return {
    addresses, userCard, card, assets, assetsB, strategy, clmm, positionOpen: vault.positionOpen, supply: shareMint.supply, decimals: shareMint.decimals,
    tokens: tokensInfo ? unpackAccount(userTokens, tokensInfo).amount : 0n,
    shares: userSharesInfo ? unpackAccount(userShares, userSharesInfo).amount : 0n,
  };
}

export function quoteVaultV2(data: VaultV2Snapshot, kind: "deposit" | "withdraw", amount: bigint) {
  const { assets, supply } = data;
  if (amount <= 0n) throw Error("Введите положительную сумму.");
  if (data.positionOpen) throw Error("Сначала закройте CLMM-позицию Vault.");
  if (data.assetsB > 0n) throw Error("Используйте погашение shares в двух токенах.");
  if (kind === "deposit" && supply === 0n && assets === 0n) return amount;
  if (supply === 0n || assets === 0n) throw Error("Некорректное состояние shares.");
  const output = kind === "deposit" ? amount * supply / assets : amount * assets / supply;
  if (output === 0n) throw Error("Слишком маленькая сумма.");
  return output;
}

export async function buildVaultV2Transaction(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  operator: PublicKey, mint: PublicKey, kind: "initialize" | "deposit" | "withdraw",
  amount = 0n, minimum = 0n, paired?: { mintB: PublicKey; minB: bigint },
): Promise<Transaction> {
  await ensureTestNetwork(c, network);
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const addresses = vaultV2Addresses(p.programId, operator, mint);
  const systemProgram = SystemProgram.programId;
  if (kind === "initialize") {
    if (!wallet.publicKey.equals(operator)) throw Error("Подключите кошелёк оператора Vault.");
    return p.methods.initializeVaultV2().accountsStrict({
      operator, mintA: mint, ...addresses, tokenProgram: TOKEN_PROGRAM_ID, systemProgram,
    }).preInstructions(vaultComputeBudget()).transaction();
  }
  const owner = wallet.publicKey;
  const userTokens = getAssociatedTokenAddressSync(mint, owner);
  const userShares = getAssociatedTokenAddressSync(addresses.shareMint, owner);
  if (amount <= 0n || [amount, minimum, paired?.minB ?? 0n].some(value => value < 0n || value > 2n ** 64n - 1n)
      || (!paired && minimum === 0n))
    throw Error("Сумма вне диапазона u64.");
  const accounts = {
    owner, mintA: mint, ...addresses, userTokens, userShares,
    userCard: userCardAddress(p.programId, addresses.vault, owner),
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram,
  };
  const prepare = [
    ...vaultComputeBudget(),
    createAssociatedTokenAccountIdempotentInstruction(owner, userTokens, owner, mint),
    createAssociatedTokenAccountIdempotentInstruction(owner, userShares, owner, addresses.shareMint),
  ];
  const bn = (value: bigint) => new BN(value.toString());
  if (paired) {
    if (kind !== "withdraw") throw Error("Допускается только погашение в A/B.");
    const userB = getAssociatedTokenAddressSync(paired.mintB, owner);
    return p.methods.withdrawVaultPair(bn(amount), bn(minimum), bn(paired.minB)).accountsStrict({
      base: accounts, mintB: paired.mintB, userB,
      strategy: vaultStrategyAddress(p.programId, addresses.vault),
      reserveB: vaultReserveAddress(p.programId, addresses.vault, paired.mintB),
    }).preInstructions([...prepare,
      createAssociatedTokenAccountIdempotentInstruction(owner, userB, owner, paired.mintB),
    ]).transaction();
  }
  const method = kind === "deposit"
    ? p.methods.depositVaultV2(bn(amount), bn(minimum))
    : p.methods.withdrawVaultV2(bn(amount), bn(minimum));
  return method.accountsStrict(accounts).preInstructions(prepare).transaction();
}
