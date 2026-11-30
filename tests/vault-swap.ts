import * as anchor from "@coral-xyz/anchor";
import { assert } from "chai";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAccount, getMint } from "@solana/spl-token";
import { createTestPool } from "../scripts/lib/defi-fixture";
import { RAYDIUM_DEVNET } from "../shared/defi";
import { loadAmmMarket } from "../shared/market";
import { ensureTestNetwork } from "../shared/rpc";
import { quoteSwap } from "../shared/swap";
import { buildVaultSwap, configureVaultSwap } from "../shared/vault-swap";
import { buildVaultV2Transaction, loadVaultV2, vaultReserveAddress } from "../shared/vault-v2";

const runLocal = process.env.TRUSTPAY_VAULT_CPI_LOCAL === "1";
(runLocal ? describe : describe.skip)("Week12 Vault CPMM CPI on cloned Raydium bytecode", function () {
  this.timeout(90_000);

  it("swaps both ways from PDA reserves and redeems A/B without dilution", async () => {
    const provider = anchor.AnchorProvider.env();
    const c = provider.connection;
    await ensureTestNetwork(c, "localnet");
    const p = anchor.workspace.Trustpay as anchor.Program;
    const wallet = provider.wallet as anchor.Wallet;
    const operator = wallet.publicKey;
    const fixture = await createTestPool(c, wallet.payer, true);
    const pool = new PublicKey(fixture.pool);
    const mintA = new PublicKey(fixture.mintA);
    const mintB = new PublicKey(fixture.mintB);
    const getVault = async () => (await loadVaultV2(c, p, operator, mintA, operator))!;
    const run = async (kind: "initialize" | "deposit" | "withdraw", amount = 0n, limit = 0n, paired?: { mintB: PublicKey; minB: bigint }) =>
      provider.sendAndConfirm(await buildVaultV2Transaction(c, wallet, p.idl, "localnet", operator, mintA, kind, amount, limit, paired));
    const swap = async (mint: PublicKey, amount: bigint, slippage = 100) => {
      const market = await loadAmmMarket(c, pool, "localnet");
      return buildVaultSwap(c, wallet, p.idl, "localnet", mintA, await getVault(), quoteSwap(market, operator, mint, amount, slippage));
    };
    const rejected = async (work: () => Promise<unknown>, reason?: string) => {
      try { await work(); } catch (error) {
        if (reason) assert.include(String(error), reason);
        return;
      }
      assert.fail("Transaction should have been rejected");
    };

    await run("initialize");
    await run("deposit", 10_000_000n, 10_000_000n);
    await provider.sendAndConfirm(await configureVaultSwap(c, wallet, p.idl, "localnet", mintA, pool));
    const initial = await getVault();
    const reserveB = vaultReserveAddress(p.programId, initial.addresses.vault, mintB);
    assert.isTrue((await getAccount(c, reserveB)).owner.equals(initial.addresses.authority));

    await rejected(async () => provider.sendAndConfirm(await swap(mintA, 1_000_000n, 1)));
    const stale = await swap(mintA, 1_000_000n);
    stale.instructions[stale.instructions.length - 1].data = p.coder.instruction.encode("swapVault", {
      aToB: true, amount: new anchor.BN(1_000_000), minimum: new anchor.BN(1), slippageBps: 100, deadline: new anchor.BN(1),
    });
    await rejected(() => provider.sendAndConfirm(stale), "InvalidStrategyDeadline");
    const excessiveMinimum = await swap(mintA, 1_000_000n);
    excessiveMinimum.instructions[excessiveMinimum.instructions.length - 1].data = p.coder.instruction.encode("swapVault", {
      aToB: true, amount: new anchor.BN(1_000_000), minimum: new anchor.BN(1_100_000),
      slippageBps: 100, deadline: new anchor.BN(Math.floor(Date.now() / 1000) + 30),
    });
    await rejected(() => provider.sendAndConfirm(excessiveMinimum));
    const outsider = Keypair.generate();
    const unauthorized = await swap(mintA, 1_000_000n);
    unauthorized.instructions[unauthorized.instructions.length - 1].keys[0].pubkey = outsider.publicKey;
    await rejected(() => provider.sendAndConfirm(unauthorized, [outsider]));
    const badReserve = await swap(mintA, 1_000_000n);
    const badKey = badReserve.instructions[badReserve.instructions.length - 1].keys.find(key => key.pubkey.equals(reserveB))!;
    badKey.pubkey = initial.addresses.reserveA;
    await rejected(() => provider.sendAndConfirm(badReserve));
    assert.strictEqual((await getVault()).assets, initial.assets);
    assert.strictEqual((await getVault()).assetsB, 0n);

    const forward = await provider.sendAndConfirm(await swap(mintA, 1_000_000n));
    const after = await getVault();
    assert.strictEqual(after.assets, 9_000_000n);
    assert.isTrue(after.assetsB > 990_000n);
    assert.strictEqual(after.supply, initial.supply);
    await rejected(() => run("deposit", 1_000_000n, 1n), "UsePairWithdrawal");
    await rejected(() => run("withdraw", 1_000_000n, 1n), "UsePairWithdrawal");
    const halfA = after.assets / 2n;
    const halfB = after.assetsB / 2n;
    await run("withdraw", 5_000_000n, halfA, { mintB, minB: halfB });
    const afterPair = await getVault();
    assert.strictEqual(afterPair.assets, after.assets - halfA);
    assert.strictEqual(afterPair.assetsB, after.assetsB - halfB);
    assert.strictEqual(afterPair.supply, 5_000_000n);
    assert.strictEqual(afterPair.card!.withdrawnB.toString(), halfB.toString());

    const reverse = await provider.sendAndConfirm(await swap(mintB, afterPair.assetsB));
    const restored = await getVault();
    assert.strictEqual(restored.assetsB, 0n);
    assert.isTrue(restored.assets > afterPair.assets);
    await run("withdraw", restored.supply, restored.assets);
    assert.strictEqual((await getMint(c, initial.addresses.shareMint)).supply, 0n);
    for (const signature of [forward, reverse]) {
      const tx = await c.getParsedTransaction(signature, "confirmed");
      const groups = tx?.meta?.innerInstructions ?? [];
      assert.isTrue(groups.some(group => tx!.transaction.message.instructions[group.index].programId.equals(p.programId) &&
        group.instructions.some(ix => ix.programId.equals(RAYDIUM_DEVNET))));
      assert.isFalse(tx!.transaction.message.instructions.some(ix => ix.programId.equals(RAYDIUM_DEVNET)));
    }
  });
});
