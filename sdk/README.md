# sdk

A typed, dependency-free client for the daemon's control port.

```ts
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect } from "./client.js";

// The control port refuses clients without this device's credential.
const controlToken = readFileSync(join(homedir(), ".Roan", "secrets", "control-token"), "utf8").trim();
const client = connect("ws://127.0.0.1:6769/ws", { controlToken });
console.log(await client.state());
await client.send("hello");
client.close();
```

`../docs/api.md` §7 is the full exported surface (types included) and the
protocol this speaks, frame by frame. The SDK's state/frame types are a
subset of the wire shapes: extra fields arrive at runtime, untyped. `client.ts` uses the
runtime's global `WebSocket` (Node 22 has one) and imports nothing, so it does
not pull `ws` into an embedder.

The package sits outside `tsconfig.json`'s `src` tree, so it has its own config:

```
npx tsc -p sdk/tsconfig.json --noEmit
```

Tests live in `tests/sdk-client.test.ts` (run with `npx tsx --test
tests/*.test.ts`) and drive it against a fake WebSocket server, never a real
daemon.
