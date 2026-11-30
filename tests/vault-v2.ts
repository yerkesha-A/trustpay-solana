import * as anchor from "@coral-xyz/anchor";
import { assert } from "chai";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import {
  createMint, freezeAccount, getAccount, getMint, getOrCreateAssociatedTokenAccount, thawAccount,
  mintTo, TOKEN_PROGRAM_ID, transfer,
} from "@solana/spl-token";
import { ensureTestNetwork } from "../shared/rpc";
import { buildVaultV2Transaction, loadVaultV2, userCardAddress, vaultV2Addresses } from "../shared/vault-v2";

describe("Week10 proportional Vault V2", function () {
  this.timeout(60_000);

  const provider = anchor.AnchorProvider.env();
  const p = anchor.workspace.Trustpay as anchor.Program;
  const c = provider.connection;
  const alice = (provider.wallet as anchor.Wallet).payer;
  const bob = Keypair.generate();

  it("prices deposits and withdrawals at the updated exchange rate and records each owner", async () => {
    await ensureTestNetwork(c, "localnet");
    const operator = alice.publicKey;
    await provider.sendAndConfirm(new Transaction().add(SystemProgram.transfer({
      fromPubkey: operator, toPubkey: bob.publicKey, lamports: 20_000_000,
    })));
    const mint = await createMint(c, alice, operator, operator, 0);
    const accounts = vaultV2Addresses(p.programId, operator, mint);
    const a = (await getOrCreateAssociatedTokenAccount(c, alice, mint, operator)).address;
    const b = (await getOrCreateAssociatedTokenAccount(c, alice, mint, bob.publicKey)).address;
    for (const address of [a, b]) await mintTo(c, alice, mint, address, alice, 1000n);
    const run = async (key: Keypair, action: "initialize" | "deposit" | "withdraw", amount = 0n, limit = 0n) =>
      provider.sendAndConfirm(await buildVaultV2Transaction(
        c, new anchor.Wallet(key), p.idl, "localnet", operator, mint, action, amount, limit,
      ), key === alice ? [] : [key]);
    const aliceCard = userCardAddress(p.programId, accounts.vault, operator);
    const bobCard = userCardAddress(p.programId, accounts.vault, bob.publicKey);

    await run(alice, "initialize");
    assert.isTrue((await getMint(c, accounts.shareMint)).mintAuthority!.equals(accounts.authority));
    assert.isTrue((await getAccount(c, accounts.reserveA)).owner.equals(accounts.authority));
    await run(alice, "deposit", 100n, 100n);

    // Direct transfers do not change the share rate or let the first depositor capture excess.
    await transfer(c, alice, a, accounts.reserveA, alice, 7n);
    await p.methods.fundVaultV2(new anchor.BN(25)).accountsStrict({
      donor: operator, mintA: mint, ...accounts, source: a, tokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();
    const beforeBob = await loadVaultV2(c, p, operator, mint, bob.publicKey);
    assert.strictEqual(beforeBob!.assets, 125n);
    assert.strictEqual(beforeBob!.supply, 100n);
    try {
      await run(bob, "deposit", 25n, 21n);
      assert.fail("Minimum should fail");
    } catch (e) {
      assert.include(String(e), "BelowMinimum");
    }
    assert.isNull(await c.getAccountInfo(bobCard));

    const deposit = await run(bob, "deposit", 25n, 20n);
    assert.strictEqual((await loadVaultV2(c, p, operator, mint, bob.publicKey))!.shares, 20n);
    assert.strictEqual((await getMint(c, accounts.shareMint)).supply, 120n);
    assert.strictEqual((await getAccount(c, accounts.reserveA)).amount, 157n);
    await freezeAccount(c, alice, a, mint, alice);
    try {
      await run(alice, "withdraw", 100n, 125n);
      assert.fail("Frozen destination should fail");
    } catch (e) {
      assert.include(String(e), "Account is frozen");
    }
    assert.strictEqual((await getMint(c, accounts.shareMint)).supply, 120n);
    assert.strictEqual((await loadVaultV2(c, p, operator, mint, operator))!.card!.withdrawnA.toString(), "0");
    await thawAccount(c, alice, a, mint, alice);
    const withdrawal = await run(alice, "withdraw", 100n, 125n);
    await run(bob, "withdraw", 20n, 25n);
    assert.strictEqual((await getMint(c, accounts.shareMint)).supply, 0n);
    assert.strictEqual((await getAccount(c, accounts.reserveA)).amount, 7n);
    assert.strictEqual((await getAccount(c, b)).amount, 1000n);

    const aliceInfo = p.coder.accounts.decode("userCard", (await c.getAccountInfo(aliceCard))!.data);
    const bobInfo = p.coder.accounts.decode("userCard", (await c.getAccountInfo(bobCard))!.data);
    assert.isTrue(aliceInfo.owner.equals(operator) && aliceInfo.vault.equals(accounts.vault));
    assert.isTrue(bobInfo.owner.equals(bob.publicKey) && bobInfo.vault.equals(accounts.vault));
    assert.deepEqual([aliceInfo.depositedA, aliceInfo.withdrawnA, aliceInfo.mintedShares, aliceInfo.burnedShares].map(String), ["100", "125", "100", "100"]);
    assert.deepEqual([bobInfo.depositedA, bobInfo.withdrawnA, bobInfo.mintedShares, bobInfo.burnedShares].map(String), ["25", "25", "20", "20"]);
    for (const [sig, operation, authority] of [
      [deposit, "mintTo", accounts.authority.toBase58()],
      [withdrawal, "transferChecked", accounts.authority.toBase58()],
      [withdrawal, "burn", operator.toBase58()],
    ]) {
      const tx = await c.getParsedTransaction(sig, "confirmed");
      const inner = tx?.meta?.innerInstructions?.flatMap(group => group.instructions) ?? [];
      assert.isTrue(inner.some(ix => "parsed" in ix && ix.programId.equals(TOKEN_PROGRAM_ID) &&
        ix.parsed.type === operation && (ix.parsed.info.authority ?? ix.parsed.info.mintAuthority) === authority), operation);
    }
  });
});
