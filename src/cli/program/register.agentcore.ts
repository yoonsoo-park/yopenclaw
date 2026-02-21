import type { Command } from "commander";
import express from "express";
import { randomUUID } from "node:crypto";
import { agentCommand } from "../../commands/agent.js";
import { defaultRuntime } from "../../runtime.js";
import { runCommandWithRuntime } from "../cli-utils.js";
import { AgentCoreMemoryManager } from "../../agents/pi-embedded-runner/memory-agentcore.js";
import { createDefaultDeps } from "../deps.js";


export function registerAgentCoreCommand(program: Command) {
  program
    .command("agentcore-server")
    .description("Run OpenClaw as an AWS Bedrock AgentCore Server")
    .option("-p, --port <port>", "Port to bind to", "8080")
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        const port = parseInt(opts.port, 10) || 8080;
        const app = express();

        app.use(express.json());

        app.get("/ping", (req, res) => {
          res.status(200).send("OK");
        });

        app.post("/invocations", async (req, res) => {
          const sessionId = req.headers["x-amzn-bedrock-agentcore-runtime-session-id"] as string;
          const tenantId = req.body.tenantId;
          const input = req.body.input;

          if (!input) {
            defaultRuntime.error("Received invocation with missing 'input'");
            return res.status(400).json({ error: "Missing 'input' field in payload" });
          }

          defaultRuntime.log(`Received invocation: sessionId=${sessionId}, tenantId=${tenantId}`);

          try {
            const deps = createDefaultDeps();
            const memoryManager = new AgentCoreMemoryManager();
            const activeSessionId = sessionId || randomUUID();
            
            await memoryManager.restoreSession(activeSessionId);

            const response = await agentCommand(
              {
                message: input,
                sessionId: activeSessionId,
                extraSystemPrompt: tenantId ? `Tenant Context: ${tenantId}` : undefined,
              },
              defaultRuntime,
              deps
            );

            await memoryManager.saveSession(activeSessionId);

            const payloads = response?.payloads ?? [];
            const text =
              payloads
                .map((p: any) => p.text)
                .filter(Boolean)
                .join("\n") || "No response from agent";

            res.status(200).json({ result: text });
          } catch (err) {
            defaultRuntime.error(`AgentCore Invocation Error: ${String(err)}`);
            res.status(500).json({ error: String(err) });
          }
        });

        app.listen(port, "0.0.0.0", () => {
          defaultRuntime.log(`AgentCore Server listening on port ${port}`);
        });

        // Keep the process alive
        await new Promise(() => {});
      });
    });
}
