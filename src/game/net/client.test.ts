import { describe, expect, it } from "vitest";
import { NetworkClient } from "./client";

describe("NetworkClient.reset", () => {
  it("forgets every callback a game registered", () => {
    const client = new NetworkClient();
    client.onConnect = () => {};
    client.onPlayerLeft = () => {};
    client.onChat = () => {};
    client.reset();
    expect(client.onConnect).toBeUndefined();
    expect(client.onPlayerLeft).toBeUndefined();
    expect(client.onChat).toBeUndefined();
    expect(client.isConnected).toBe(false);
  });
});
