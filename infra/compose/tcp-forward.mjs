// TCP forwarder for the marketplace edge sidecar.
//
// The marketplace listens on 127.0.0.1 inside its container, which a published
// port cannot reach. This sidecar shares that container's network namespace
// (network_mode: service:marketplace), listens on all interfaces of that
// namespace, and forwards bytes to the loopback listener. The marketplace code
// is unchanged. Usage: node tcp-forward.mjs <listenPort> <targetHost> <targetPort>

import { connect, createServer } from "node:net";

const [listenArg, targetHost, targetArg] = process.argv.slice(2);
const listenPort = Number(listenArg);
const targetPort = Number(targetArg);
if (!Number.isSafeInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
  throw new Error("Invalid listen port");
}
if (!targetHost || !Number.isSafeInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
  throw new Error("Invalid target host or port");
}

const server = createServer((client) => {
  const upstream = connect({ host: targetHost, port: targetPort });
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on("error", close);
  client.on("close", close);
  upstream.on("error", close);
  upstream.on("close", close);
  client.pipe(upstream);
  upstream.pipe(client);
});

server.listen(listenPort, "0.0.0.0", () => {
  console.log(`forwarding 0.0.0.0:${listenPort} to ${targetHost}:${targetPort}`);
});

const stop = () => server.close(() => process.exit(0));
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
