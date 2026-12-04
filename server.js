const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

const IS_RENDER = Boolean(process.env.RENDER);

const COMPILER_TOKEN = process.env.COMPILER_TOKEN;

const wss = new WebSocket.Server({
    server,
    path: "/terminal",
    maxPayload: 128 * 1024
});

// AUTHENTICATION

function verifyToken(token) {

    if (!IS_RENDER) {
        return true;
    }

    if (!COMPILER_TOKEN || typeof token !== "string") {
        return false;
    }

    const expected = Buffer.from(COMPILER_TOKEN);
    const received = Buffer.from(token);

    if (expected.length !== received.length) {
        return false;
    }

    return crypto.timingSafeEqual(
        expected,
        received
    );

}

// SERVE WEBSITE

app.get("/", (req, res) => {

    res.sendFile(
        path.join(__dirname, "index.html")
    );

});

app.get("/style.css", (req, res) => {

    res.sendFile(
        path.join(__dirname, "style.css")
    );

});

app.get("/script.js", (req, res) => {

    res.setHeader("Cache-Control", "no-cache");

    res.sendFile(
        path.join(__dirname, "script.js")
    );

});

// HEALTH CHECK

app.get("/health", (req, res) => {

    res.status(200).json({
        status: "online",
        service: "AMIH Compiler"
    });

});

// WEBSOCKET CONNECTION

wss.on("connection", (ws) => {

    let javaProcess = null;
    let workDir = null;
    let timer = null;

    let running = false;
    let stopped = false;
    let acceptingInput = false;

    let authenticated = !IS_RENDER;

    let outputSize = 0;

    // SEND MESSAGE

    function send(type, data = {}) {

        if (ws.readyState === WebSocket.OPEN) {

            ws.send(JSON.stringify({
                type,
                ...data
            }));

        }

    }

    // CLEANUP

    function cleanup() {

        clearTimeout(timer);

        timer = null;

        if (workDir) {

            try {

                fs.rmSync(workDir, {
                    recursive: true,
                    force: true
                });

            } catch (error) {

                console.error(error.message);

            }

            workDir = null;

        }

        javaProcess = null;

        running = false;
        acceptingInput = false;

    }

    // STOP PROGRAM

    function stopProgram() {

        stopped = true;
        acceptingInput = false;

        if (javaProcess) {

            javaProcess.kill("SIGKILL");

        }

    }

    // SEND OUTPUT

    function output(data) {

        if (stopped) return;

        const text = data.toString();

        outputSize += Buffer.byteLength(text);

        if (outputSize > 1024 * 1024) {

            send("error", {
                data: "Output limit exceeded."
            });

            stopProgram();

            return;

        }

        send("output", {
            data: text
        });

    }

    // RUN JAVA PROGRAM

    function runJava() {

        if (stopped) {

            send("stopped");

            cleanup();

            return;

        }

        javaProcess = spawn(
            "java",
            [
                "-Xmx128m",
                "-cp",
                workDir,
                "Main"
            ],
            {
                cwd: workDir,
                windowsHide: true,
                env: {
                    PATH: process.env.PATH,
                    SystemRoot: process.env.SystemRoot
                }
            }
        );

        const processRef = javaProcess;

        processRef.stdin.on("error", () => {});

        processRef.on("spawn", () => {

            acceptingInput = true;

            send("started");

            send("input");

        });

        processRef.stdout.on("data", output);

        processRef.stderr.on("data", output);

        processRef.on("error", (error) => {

            send("error", {
                data: error.message
            });

        });

        processRef.on("close", (code) => {

            acceptingInput = false;

            if (stopped) {

                send("stopped");

            } else {

                send("finished", {
                    exitCode: code ?? 1
                });

            }

            cleanup();

        });

    }

    // COMPILE JAVA PROGRAM

    function compileJava(code) {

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

        if (Buffer.byteLength(code) > 100 * 1024) {

            send("error", {
                data: "Source code size limit exceeded."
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

        try {

            workDir = fs.mkdtempSync(
                path.join(os.tmpdir(), "amih-")
            );

            const filePath = path.join(
                workDir,
                "Main.java"
            );

            fs.writeFileSync(
                filePath,
                code,
                "utf8"
            );

        } catch (error) {

            send("error", {
                data: error.message
            });

            send("finished", {
                exitCode: 1
            });

            cleanup();

            return;

        }

        // EXECUTION TIME LIMIT

        timer = setTimeout(() => {

            send("error", {
                data: "Execution time limit exceeded."
            });

            stopProgram();

        }, 120000);

        // COMPILE JAVA

        javaProcess = spawn(
            "javac",
            ["-encoding", "UTF-8", "Main.java"],
            {
                cwd: workDir,
                windowsHide: true,
                env: {
                    PATH: process.env.PATH,
                    SystemRoot: process.env.SystemRoot
                }
            }
        );

        javaProcess.stdin.on("error", () => {});

        javaProcess.stdout.on("data", output);

        javaProcess.stderr.on("data", output);

        javaProcess.on("error", (error) => {

            send("error", {
                data: error.message
            });

        });

        javaProcess.on("close", (code) => {

            javaProcess = null;

            if (stopped) {

                send("stopped");

                cleanup();

            } else if (code === 0) {

                runJava();

            } else {

                send("finished", {
                    exitCode: code ?? 1
                });

                cleanup();

            }

        });

    }

    // RECEIVE CLIENT MESSAGES

    ws.on("message", (data) => {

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

            // AUTHENTICATE USER

            case "authenticate":

                if (running) break;

                authenticated = verifyToken(
                    message.token
                );

                if (authenticated) {

                    send("authenticated", {
                        success: true
                    });

                } else {

                    send("error", {
                        code: "AUTH_FAILED",
                        data: "Invalid compiler access key."
                    });

                }

                break;

            // START PROGRAM

            case "start":

                if (running) break;

                if (!authenticated) {

                    authenticated = verifyToken(
                        message.token
                    );

                }

                if (!authenticated) {

                    send("error", {
                        code: "AUTH_FAILED",
                        data: "Unauthorized access. Invalid compiler access key."
                    });

                    send("finished", {
                        exitCode: 1
                    });

                    break;

                }

                if (typeof message.code === "string") {

                    compileJava(message.code);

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
                    authenticated &&
                    running &&
                    acceptingInput &&
                    javaProcess &&
                    javaProcess.stdin.writable &&
                    typeof message.data === "string"
                ) {

                    javaProcess.stdin.write(
                        message.data
                    );

                }

                break;

            // STOP PROGRAM

            case "stop":

                if (!authenticated) {

                    send("error", {
                        code: "AUTH_FAILED",
                        data: "Authentication required."
                    });

                    break;

                }

                if (running) {

                    stopProgram();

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

        authenticated = false;

        if (javaProcess) {

            stopProgram();

        } else {

            cleanup();

        }

    });

    // CONNECTION ERROR

    ws.on("error", (error) => {

        console.error(
            "WebSocket error:",
            error.message
        );

        stopProgram();

    });

});

// START SERVER

const HOST = IS_RENDER
    ? "0.0.0.0"
    : "127.0.0.1";

if (IS_RENDER && !COMPILER_TOKEN) {

    console.error(
        "COMPILER_TOKEN is missing in Render environment variables."
    );

    process.exit(1);

}

server.listen(PORT, HOST, () => {

    console.log("================================");
    console.log("AMIH Compiler Server is running!");
    console.log(`Port: ${PORT}`);
    console.log(`Host: ${HOST}`);
    console.log(`Environment: ${IS_RENDER ? "Render" : "Local"}`);
    console.log("================================");

    if (!IS_RENDER) {

        console.log(
            `http://127.0.0.1:${PORT}`
        );

    }

});
