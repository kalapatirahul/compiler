const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;
const IS_RENDER = Boolean(process.env.RENDER);

const MAX_CODE_SIZE = 100 * 1024;
const MAX_OUTPUT_SIZE = 1024 * 1024;
const MAX_ACTIVE_PROGRAMS = 2;

let activePrograms = 0;

const wss = new WebSocket.Server({
    server,
    path: "/terminal",
    maxPayload: 128 * 1024
});

// SERVE WEBSITE

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/style.css", (req, res) => {
    res.sendFile(path.join(__dirname, "style.css"));
});

app.get("/script.js", (req, res) => {
    res.setHeader("Cache-Control", "no-cache");

    res.sendFile(path.join(__dirname, "script.js"));
});

// HEALTH CHECK

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "online",
        service: "AMIH Compiler",
        executionConfigured: Boolean(
            process.env.E2B_API_KEY &&
            process.env.E2B_TEMPLATE
        )
    });
});

// WEBSOCKET CONNECTION

wss.on("connection", (ws) => {

    let sandbox = null;
    let command = null;

    let running = false;
    let stopped = false;
    let acceptingInput = false;

    let outputSize = 0;
    let timer = null;

    // SEND MESSAGE

    function send(type, data = {}) {

        if (ws.readyState === WebSocket.OPEN) {

            ws.send(JSON.stringify({
                type,
                ...data
            }));

        }

    }

    // SEND OUTPUT

    function output(data) {

        if (stopped) return;

        const text = String(data);

        outputSize += Buffer.byteLength(text);

        if (outputSize > MAX_OUTPUT_SIZE) {

            send("error", {
                data: "Output limit exceeded."
            });

            void stopProgram();

            return;

        }

        send("output", {
            data: text
        });

    }

    // STOP PROGRAM

    async function stopProgram() {

        stopped = true;
        acceptingInput = false;

        if (sandbox) {

            try {

                await sandbox.kill();

            } catch (error) {

                console.error(error.message);

            }

        }

    }

    // RUN JAVA PROGRAM

    async function compileJava(code) {

        if (running) return;

        if (!code.trim()) {

            send("error", {
                data: "Please enter some Java code."
            });

            send("finished", {
                exitCode: 1
            });

            return;

        }

        if (Buffer.byteLength(code) > MAX_CODE_SIZE) {

            send("error", {
                data: "Source code size limit exceeded."
            });

            send("finished", {
                exitCode: 1
            });

            return;

        }

        if (activePrograms >= MAX_ACTIVE_PROGRAMS) {

            send("error", {
                data: "Server is busy. Please try again."
            });

            send("finished", {
                exitCode: 1
            });

            return;

        }

        if (
            !process.env.E2B_API_KEY ||
            !process.env.E2B_TEMPLATE
        ) {

            send("error", {
                data: "Java execution service is not configured."
            });

            send("finished", {
                exitCode: 1
            });

            return;

        }

        running = true;
        stopped = false;
        acceptingInput = false;
        outputSize = 0;

        activePrograms++;

        timer = setTimeout(() => {

            send("error", {
                data: "Execution time limit exceeded."
            });

            void stopProgram();

        }, 120000);

        let exitCode = 1;

        try {

            const { Sandbox } = await import("e2b");

            sandbox = await Sandbox.create(
                process.env.E2B_TEMPLATE,
                {
                    timeoutMs: 120000,
                    allowInternetAccess: false
                }
            );

            if (stopped) return;

            // CREATE JAVA FILE

            await sandbox.files.write(
                "/tmp/Main.java",
                code
            );

            if (stopped) return;

            // COMPILE JAVA

            const compileResult =
                await sandbox.commands.run(
                    "javac -encoding UTF-8 -d /tmp /tmp/Main.java",
                    {
                        timeoutMs: 30000,
                        onStdout: output,
                        onStderr: output
                    }
                );

            if (compileResult.exitCode !== 0) {

                exitCode = compileResult.exitCode;
                return;

            }

            if (stopped) return;

            // EXECUTE JAVA

            command = await sandbox.commands.run(
                "java -Xmx128m -cp /tmp Main",
                {
                    background: true,
                    stdin: true,
                    timeoutMs: 60000,
                    onStdout: output,
                    onStderr: output
                }
            );

            if (stopped) return;

            acceptingInput = true;

            send("started");
            send("input");

            const result = await command.wait();

            exitCode = result.exitCode;

        } catch (error) {

            if (!stopped) {

                if (typeof error.exitCode === "number") {

                    exitCode = error.exitCode;

                    send("error", {
                        data: "Java program exited with code " +
                            exitCode
                    });

                } else {

                    send("error", {
                        data: "Execution service error."
                    });

                    console.error(error.message);

                }

            }

        } finally {

            clearTimeout(timer);

            timer = null;
            acceptingInput = false;

            if (sandbox) {

                try {

                    await sandbox.kill();

                } catch (error) {

                    console.error(error.message);

                }

            }

            sandbox = null;
            command = null;

            running = false;

            activePrograms--;

            if (stopped) {

                send("stopped");

            } else {

                send("finished", {
                    exitCode: exitCode
                });

            }

        }

    }

    // RECEIVE CLIENT MESSAGES

    ws.on("message", async (data) => {

        let message;

        try {

            message = JSON.parse(
                data.toString()
            );

        } catch {

            send("error", {
                data: "Invalid request."
            });

            return;

        }

        if (
            !message ||
            typeof message !== "object"
        ) {

            return;

        }

        switch (message.type) {

            // START PROGRAM

            case "start":

                if (running) break;

                if (typeof message.code === "string") {

                    void compileJava(message.code);

                } else {

                    send("error", {
                        data: "Invalid Java source code."
                    });

                    send("finished", {
                        exitCode: 1
                    });

                }

                break;

            // RUNTIME INPUT

            case "input":

                if (
                    running &&
                    acceptingInput &&
                    !stopped &&
                    command &&
                    typeof message.data === "string" &&
                    Buffer.byteLength(message.data) <= 4096
                ) {

                    try {

                        await command.sendStdin(
                            message.data
                        );

                    } catch (error) {

                        send("error", {
                            data: "Unable to send input."
                        });

                    }

                }

                break;

            // STOP PROGRAM

            case "stop":

                if (running) {

                    await stopProgram();

                } else {

                    send("stopped");

                }

                break;

            // UNKNOWN REQUEST

            default:

                send("error", {
                    data: "Unknown request type."
                });

        }

    });

    // CONNECTION CLOSED

    ws.on("close", () => {

        if (running) {

            void stopProgram();

        }

    });

    // CONNECTION ERROR

    ws.on("error", (error) => {

        console.error(
            "WebSocket error:",
            error.message
        );

        if (running) {

            void stopProgram();

        }

    });

});

// START SERVER

const HOST = IS_RENDER
    ? "0.0.0.0"
    : "127.0.0.1";

server.listen(PORT, HOST, () => {

    console.log("================================");
    console.log("AMIH Compiler Server is running!");
    console.log(`Port: ${PORT}`);
    console.log(`Host: ${HOST}`);
    console.log("Password-free frontend enabled");
    console.log("================================");

    if (!IS_RENDER) {

        console.log(
            `http://127.0.0.1:${PORT}`
        );

    }

});
