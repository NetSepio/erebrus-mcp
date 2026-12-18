import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildEgressConfig,
  MIXED_INBOUND_TAG,
  PROXY_HOST,
  WG_TAG,
  interfacePrefixes,
  singleIpv4HostCidr,
  splitHostPort,
} from "../src/egress/config.js";

/**
 * The shared contract with `erebrus-vpn/test/vpn_config_test.dart`. Two
 * implementations of one config is the risk this file exists to contain: if
 * this copy drifts, the symptom is an agent that silently leaks its own IP.
 */
const bundle = {
  wireguard: {
    server_public_key: "c2VydmVyLXB1YmxpYy1rZXktMzItYnl0ZXMtbG9uZy0h",
    endpoint: "node.example.com:51820",
    address: "100.64.0.8/32, fd00:64:64::8/128",
    dns: "10.0.0.53",
  },
};

function config(extra: Record<string, unknown> = {}) {
  return buildEgressConfig({
    bundle,
    clientPrivateKey: "Y2xpZW50LXByaXZhdGUta2V5LTMyLWJ5dGVzLWxvbmch",
    proxyPort: 41234,
    ...extra,
  }) as Record<string, any>;
}

test("binds one loopback mixed inbound and no TUN", () => {
  const c = config();
  assert.equal(c.inbounds.length, 1);
  const inbound = c.inbounds[0];
  assert.equal(inbound.type, "mixed");
  assert.equal(inbound.tag, MIXED_INBOUND_TAG);
  // A proxy on 0.0.0.0 is an open relay for the agent host's whole LAN.
  assert.equal(inbound.listen, PROXY_HOST);
  assert.equal(inbound.listen_port, 41234);
  assert.ok(!c.inbounds.some((i: any) => i.type === "tun"), "an agent process must not hold a TUN");
});

test("routes everything into the WireGuard endpoint", () => {
  const c = config();
  assert.equal(c.route.final, WG_TAG);
  assert.equal(c.endpoints.length, 1);
  const wg = c.endpoints[0];
  assert.equal(wg.tag, WG_TAG);
  assert.equal(wg.mtu, 1280);
  assert.deepEqual(wg.address, ["100.64.0.8/32", "fd00:64:64::8/128"]);
  assert.equal(wg.peers[0].address, "node.example.com");
  assert.equal(wg.peers[0].port, 51820);
  assert.deepEqual(wg.peers[0].allowed_ips, ["0.0.0.0/0", "::/0"]);
  assert.equal(wg.peers[0].persistent_keepalive_interval, 25);
});

test("exactly one direct bypass, for the peer the tunnel dials", () => {
  const c = config();
  const bypasses = c.route.rules.filter(
    (r: any) => r.outbound === "direct" && !r.inbound && !r.ip_cidr?.includes("127.0.0.0/8"),
  );
  assert.equal(bypasses.length, 1, "a second bypass is how traffic escapes the tunnel");
  assert.deepEqual(bypasses[0].domain, ["node.example.com"]);
  // Tunnel ingress is rejected first, so it cannot match the bypass. The
  // bypass still comes before the catch-all, or the handshake is routed into
  // the tunnel it is trying to build.
  assert.deepEqual(c.route.rules[0], { inbound: [WG_TAG], action: "reject" });
  assert.equal(c.route.rules[1], bypasses[0]);
  const rejectAt = c.route.rules.findIndex((r: any) => r.action === "reject" && r.inbound?.includes(WG_TAG));
  const hijackAt = c.route.rules.findIndex((r: any) => r.action === "hijack-dns");
  const loopbackAt = c.route.rules.findIndex((r: any) => r.ip_cidr?.includes("127.0.0.0/8"));
  // Tunnel ingress is rejected before the loopback direct rule can accept it.
  assert.ok(rejectAt === 0 && rejectAt < hijackAt && hijackAt < loopbackAt);
  assert.equal(c.route.rules.filter((r: any) => r.source_ip_cidr).length, 0);
});

test("the share is the only rule ahead of the tunnel ingress reject, in every variant", () => {
  const shareOpt = { peerCidr: "100.64.0.2/32", port: 8080 };
  const shareRule = {
    inbound: [WG_TAG],
    source_ip_cidr: ["100.64.0.2/32"],
    port: [8080],
    outbound: "direct",
  };
  const reject = { inbound: [WG_TAG], action: "reject" };
  const tail = [
    { protocol: "dns", action: "hijack-dns" },
    { ip_cidr: ["127.0.0.0/8"], outbound: "direct" },
  ];
  const peers: { extra: Record<string, unknown>; bypass: Record<string, unknown>[] }[] = [
    // The bundle's endpoint hostname.
    { extra: {}, bypass: [{ domain: ["node.example.com"], outbound: "direct" }] },
    { extra: { peerAddress: "203.0.113.9" }, bypass: [{ ip_cidr: ["203.0.113.9/32"], outbound: "direct" }] },
    { extra: { peerAddress: "2001:db8::1" }, bypass: [{ ip_cidr: ["2001:db8::1/128"], outbound: "direct" }] },
    // A loopback peer needs no bypass.
    { extra: { peerAddress: PROXY_HOST }, bypass: [] },
  ];
  for (const peer of peers) {
    for (const withShare of [false, true]) {
      const rules = config({ ...peer.extra, ...(withShare ? { share: shareOpt } : {}) }).route.rules;
      assert.deepEqual(rules, [...(withShare ? [shareRule] : []), reject, ...peer.bypass, ...tail]);
      const rejectAt = rules.findIndex((r: any) => r.action === "reject" && r.inbound?.includes(WG_TAG));
      assert.equal(rejectAt, withShare ? 1 : 0);
      // Past the reject, no rule names the tunnel as an inbound again.
      assert.equal(rules.slice(rejectAt + 1).filter((r: any) => r.inbound).length, 0);
    }
  }
});

test("one share is inserted before the tunnel ingress reject", () => {
  const c = config({ share: { peerCidr: " 100.64.0.2/32 ", port: 8080 } });
  const rules = c.route.rules;
  assert.deepEqual(rules[0], {
    inbound: [WG_TAG],
    source_ip_cidr: ["100.64.0.2/32"],
    port: [8080],
    outbound: "direct",
  });
  assert.deepEqual(rules[1], { inbound: [WG_TAG], action: "reject" });
  assert.deepEqual(rules[2], { domain: ["node.example.com"], outbound: "direct" });
  const rejectAt = rules.findIndex((r: any) => r.action === "reject");
  const loopbackAt = rules.findIndex((r: any) => r.ip_cidr?.includes("127.0.0.0/8"));
  assert.ok(rejectAt < loopbackAt);
  assert.equal(rules.filter((r: any) => r.source_ip_cidr).length, 1);
  assert.equal(
    rules.filter((r: any) => r.outbound === "direct" && !r.inbound && !r.ip_cidr?.includes("127.0.0.0/8")).length,
    1,
  );
});

test("a wildcard or incomplete share is rejected", () => {
  assert.throws(() => config({ share: { peerCidr: "0.0.0.0/0", port: 80 } }), /wildcard/);
  assert.throws(() => config({ share: { peerCidr: "::/0", port: 80 } }), /wildcard/);
  assert.throws(() => config({ share: { peerCidr: "  ", port: 80 } }), /cidr/);
  assert.throws(() => config({ share: { peerCidr: "", port: 443 } }), /cidr/);
  assert.throws(() => config({ share: { peerCidr: "100.64.0.2/32", port: 0 } }), /port/);
  assert.throws(() => config({ share: { peerCidr: "100.64.0.2/32", port: 65536 } }), /port/);
});

test("a share names one IPv4 host and nothing wider", () => {
  assert.equal(singleIpv4HostCidr("100.64.0.2"), "100.64.0.2/32");
  assert.equal(singleIpv4HostCidr("100.64.0.2/32"), "100.64.0.2/32");
  assert.equal(singleIpv4HostCidr("255.255.255.255/32"), "255.255.255.255/32");
  // A bare address is written out as a /32.
  const bare = config({ share: { peerCidr: "100.64.0.2", port: 8080 } });
  assert.deepEqual(bare.route.rules[0].source_ip_cidr, ["100.64.0.2/32"]);

  for (const bad of [
    "0.0.0.0/0",
    "0/0",
    "0.0.0.0/00",
    "100.64.0.2/0",
    "100.64.0.0/24",
    "100.64.0.2/31",
    "100.64.0.2/33",
    "100.64.0.2/032",
    "100.64.0.2/",
    "100.64.0.2/32/32",
    "100.64.0.2/32,100.64.0.3/32",
    "100.64.0.2 /32",
    "::/0",
    "fd00:64:64::2",
    "fd00:64:64::2/128",
    "::ffff:100.64.0.2/128",
    "not-a-cidr",
    "010.64.0.2/32",
    "100.064.0.2",
    "100.64.0.02/32",
    "00.0.0.0/32",
    "256.64.0.2/32",
    "100.64.0",
    "100.64.0.2.1",
    "100.64.0.x/32",
  ]) {
    assert.equal(singleIpv4HostCidr(bad), undefined, `${bad} must not parse`);
    assert.throws(
      () => config({ share: { peerCidr: bad, port: 8080 } }),
      /one IPv4 host/,
      `${bad} must be refused`,
    );
  }
});

test("a pre-resolved peer is dialled as a literal and needs no DNS rule", () => {
  const c = config({ peerAddress: "203.0.113.9" });
  assert.equal(c.endpoints[0].peers[0].address, "203.0.113.9");
  assert.deepEqual(c.route.rules[0], { inbound: [WG_TAG], action: "reject" });
  assert.deepEqual(c.route.rules[1], { ip_cidr: ["203.0.113.9/32"], outbound: "direct" });
  assert.equal(c.dns.rules, undefined);
});

test("DNS resolves inside the tunnel, with the peer hostname bootstrapped outside", () => {
  const c = config();
  assert.equal(c.dns.final, "dns-remote");
  assert.equal(c.dns.strategy, "prefer_ipv4");
  const remote = c.dns.servers.find((s: any) => s.tag === "dns-remote");
  assert.equal(remote.address, "10.0.0.53");
  assert.equal(remote.detour, WG_TAG);
  const direct = c.dns.servers.find((s: any) => s.tag === "dns-direct");
  assert.equal(direct.detour, "direct");
  assert.deepEqual(c.dns.rules, [{ domain: ["node.example.com"], server: "dns-direct" }]);
});

test("refuses a bundle or a port it cannot build from", () => {
  assert.throws(() => buildEgressConfig({ bundle: {}, clientPrivateKey: "k", proxyPort: 1 }), /wireguard/);
  assert.throws(() => config({ proxyPort: 0 }), /port/);
  assert.throws(() => config({ proxyPort: 70000 }), /port/);
  assert.throws(
    () => buildEgressConfig({ bundle, clientPrivateKey: "  ", proxyPort: 1080 }),
    /private key/,
  );
});

test("parses the address and endpoint shapes nodes actually send", () => {
  assert.deepEqual(interfacePrefixes("100.64.0.8"), ["100.64.0.8/32"]);
  assert.deepEqual(interfacePrefixes("fd00::8"), ["fd00::8/128"]);
  assert.deepEqual(interfacePrefixes(" 10.0.0.2/32 , "), ["10.0.0.2/32"]);
  assert.deepEqual(splitHostPort("node.example.com:51820"), ["node.example.com", 51820]);
  assert.deepEqual(splitHostPort("[2001:db8::1]:51820"), ["2001:db8::1", 51820]);
  assert.deepEqual(splitHostPort("node.example.com"), ["node.example.com", 51820]);
});
