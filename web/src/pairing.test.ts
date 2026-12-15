import { describe, expect, test, vi } from "vitest";
import { pairingCodeFromLocation, pairingRecoveryHint, redeemPairingCode } from "./pairing.js";

describe("pairing", () => {
  test("the code comes out of the address", () => {
    expect(pairingCodeFromLocation("?pair=ABCD-1234")).toBe("ABCD-1234");
    expect(pairingCodeFromLocation("?other=1")).toBeNull();
    expect(pairingCodeFromLocation("?pair=")).toBeNull();
  });

  test("redeem posts the code and returns the token", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, controlToken: "f".repeat(64) }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(
      redeemPairingCode("ABCD-1234", fetchImpl, "http://100.64.0.2:6769"),
    ).resolves.toBe("f".repeat(64));
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://100.64.0.2:6769/pair",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "ABCD-1234" }) }),
    );
  });

  test("a refused code surfaces the daemon's reason", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ ok: false, error: "that pairing code has expired; ask for a new one" }),
        { status: 401 },
      )) as unknown as typeof fetch;
    await expect(redeemPairingCode("ABCD-1234", fetchImpl, "http://x")).rejects.toThrow(/expired/);
  });

  test("an unreachable daemon is its own reason", async () => {
    const fetchImpl = (async () => {
      throw new Error("no route");
    }) as unknown as typeof fetch;
    await expect(redeemPairingCode("ABCD-1234", fetchImpl, "http://x")).rejects.toThrow(
      /could not reach/,
    );
  });
  test("a redemption that hangs is a named timeout, not a spinner forever", async () => {
    const fetchImpl = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      })) as unknown as typeof fetch;
    await expect(redeemPairingCode("ABCD-1234", fetchImpl, "http://x", 20)).rejects.toThrow(
      /pairing timed out/,
    );
  });

  test("each pairing failure names its recovery", () => {
    expect(pairingRecoveryHint("that pairing code has expired")).toContain("five minutes");
    expect(pairingRecoveryHint("too many pairing attempts")).toContain("Wait five minutes");
    expect(pairingRecoveryHint("pairing timed out")).toContain("School networks");
    expect(pairingRecoveryHint("that pairing code is not valid")).toContain("only the newest works");
  });
});
