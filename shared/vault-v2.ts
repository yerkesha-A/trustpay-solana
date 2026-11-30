import { Buffer } from "buffer";
import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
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

type VaultState = { operator: PublicKey; mintA: PublicKey; accountedA: BN };
type UserCard = { vault: PublicKey; owner: PublicKey; depositedA: BN; withdrawnA: BN; mintedShares: BN; burnedShares: BN };
export type VaultV2Snapshot = {
  addresses: ReturnType<typeof vaultV2Addresses>;
  userCard: PublicKey;
  card: UserCard | null;
  assets: bigint;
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
  const [vaultInfo, reserveInfo, sharesInfo, cardInfo, tokensInfo, userSharesInfo] =
    await rpcRetry(() => c.getMultipleAccountsInfo([
      addresses.vault, addresses.reserveA, addresses.shareMint, userCard, userTokens, userShares,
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
  return {
    addresses, userCard, card, assets, supply: shareMint.supply, decimals: shareMint.decimals,
    tokens: tokensInfo ? unpackAccount(userTokens, tokensInfo).amount : 0n,
    shares: userSharesInfo ? unpackAccount(userShares, userSharesInfo).amount : 0n,
  };
}

export function quoteVaultV2(data: VaultV2Snapshot, kind: "deposit" | "withdraw", amount: bigint) {
  const { assets, supply } = data;
  if (amount <= 0n) throw Error("Введите положительную сумму.");
  if (kind === "deposit" && supply === 0n && assets === 0n) return amount;
  if (supply === 0n || assets === 0n) throw Error("Некорректное состояние shares.");
  const output = kind === "deposit" ? amount * supply / assets : amount * assets / supply;
  if (output === 0n) throw Error("Слишком маленькая сумма.");
  return output;
}

export async function buildVaultV2Transaction(
  c: Connection, wallet: SigningWallet, idl: Idl, network: TestNetwork,
  operator: PublicKey, mint: PublicKey, kind: "initialize" | "deposit" | "withdraw",
  amount = 0n, minimum = 0n,
): Promise<Transaction> {
  await ensureTestNetwork(c, network);
  const p = new Program(idl, new AnchorProvider(c, wallet, { commitment: "confirmed" }));
  const addresses = vaultV2Addresses(p.programId, operator, mint);
  const systemProgram = SystemProgram.programId;
  if (kind === "initialize") {
    if (!wallet.publicKey.equals(operator)) throw Error("Подключите кошелёк оператора Vault.");
    return p.methods.initializeVaultV2().accountsStrict({
      operator, mintA: mint, ...addresses, tokenProgram: TOKEN_PROGRAM_ID, systemProgram,
    }).transaction();
  }
  const owner = wallet.publicKey;
  const userTokens = getAssociatedTokenAddressSync(mint, owner);
  const userShares = getAssociatedTokenAddressSync(addresses.shareMint, owner);
  if ([amount, minimum].some(value => value <= 0n || value > 2n ** 64n - 1n))
    throw Error("Сумма вне диапазона u64.");
  const constructor = kind === "deposit" ? p.methods.depositVaultV2 : p.methods.withdrawVaultV2;
  return constructor(new BN(amount.toString()), new BN(minimum.toString())).accountsStrict({
    owner, mintA: mint, ...addresses, userTokens, userShares,
    userCard: userCardAddress(p.programId, addresses.vault, owner),
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram,
  }).preInstructions([
    createAssociatedTokenAccountIdempotentInstruction(owner, userTokens, owner, mint),
    createAssociatedTokenAccountIdempotentInstruction(owner, userShares, owner, addresses.shareMint),
  ]).transaction();
}
