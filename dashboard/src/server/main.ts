import path from "node:path";

import { AmiClient } from "./ami-client.ts";
import { CallController } from "./call-control.ts";
import { Collector } from "./collector.ts";
import { loadConfig } from "./config.ts";
import { FileManager } from "./file-manager.ts";
import { DashboardServer, loadStaticEntries } from "./http-server.ts";
import { Originator } from "./originate.ts";

async function main(): Promise<void> {
    const config = loadConfig();
    const ami = new AmiClient({
        host: config.amiHost,
        port: config.amiPort,
        username: config.amiUser,
        secret: config.amiSecret,
    });
    ami.on("connected", () => console.log("dashboard: AMI connected"));
    ami.on("disconnected", (reason) => console.warn(`dashboard: AMI disconnected (${reason})`));

    const collector = new Collector(ami);
    const originator = new Originator(ami, () => collector.getState().endpoints.map((endpoint) => endpoint.name), {
        mp3Dir: config.mp3Dir,
        faxDir: config.faxDir,
    });
    const controller = new CallController(ami, () => collector.getState().calls);
    const files = new FileManager({ mp3Dir: config.mp3Dir, tmpDir: config.faxDir });
    // dist/server/main.js から見た dist/web
    const webRoot = path.join(import.meta.dirname, "..", "web");
    const server = new DashboardServer(
        config,
        collector,
        originator,
        controller,
        files,
        webRoot,
        await loadStaticEntries(webRoot),
    );

    await server.listen();
    console.log(`dashboard: listening on ${config.bind.map((host) => `http://${host}:${config.port}/`).join(", ")}`);
    collector.start();
    ami.start();

    const shutdown = (): void => {
        collector.stop();
        ami.stop();
        void server.close().then(() => process.exit(0));
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
}

main().catch((error: unknown) => {
    console.error("dashboard: fatal", error instanceof Error ? error.message : error);
    process.exit(1);
});
