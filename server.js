const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const { FieldValue } = require("firebase-admin/firestore");
const db = require("./firebase-config");

const app = express();
const server = http.createServer(app);

// ========================================
// SERVER CONFIGURATION
// ========================================

const PORT = process.env.PORT || 3000;
const IS_RENDER = Boolean(process.env.RENDER);

const MAX_CODE_SIZE = 100 * 1024;
const MAX_OUTPUT_SIZE = 1024 * 1024;
const MAX_ACTIVE_PROGRAMS = 2;
const MAX_ACTIVE_FORMATTERS = 2;

let activePrograms = 0;
let activeFormatters = 0;

const wss = new WebSocket.Server({
    server,
    path: "/terminal",
    maxPayload: 128 * 1024
});

// ========================================
// API CONFIGURATION
// ========================================

app.use(express.json({
    limit: "640kb"
}));

const allowedOrigins = new Set([
    "https://kalapatirahul.github.io",
    "https://compiler-jra9.onrender.com",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5500",
    "http://127.0.0.1:5500"
]);

const allowedActivities = new Set([
    "login",
    "practice",
    "autotype",
    "run",
    "logout"
]);

const activityLimits = new Map();
const formatterLimits = new Map();

// ========================================
// RATE LIMITING
// ========================================

function checkRateLimit(
    storage,
    ip,
    maximum,
    duration = 60000
) {

    const now = Date.now();

    let entry = storage.get(ip);

    if (!entry || now >= entry.expires) {

        entry = {
            count: 0,
            expires: now + duration
        };

        storage.set(ip, entry);

    }

    if (entry.count >= maximum) {

        return false;

    }

    entry.count++;

    return true;

}

const limitCleanup = setInterval(() => {

    const now = Date.now();

    const limitMaps = [
        activityLimits,
        formatterLimits
    ];

    for (const storage of limitMaps) {

        for (const [ip, entry] of storage) {

            if (now >= entry.expires) {

                storage.delete(ip);

            }

        }

    }

}, 60000);

limitCleanup.unref();

// ========================================
// SERVE WEBSITE
// ========================================

app.get("/", (req, res) => {

    res.sendFile(
        path.join(__dirname, "index.html")
    );

});

app.get("/style.css", (req, res) => {

    res.setHeader(
        "Cache-Control",
        "no-cache"
    );

    res.sendFile(
        path.join(__dirname, "style.css")
    );

});

app.get("/script.js", (req, res) => {

    res.setHeader(
        "Cache-Control",
        "no-cache"
    );

    res.sendFile(
        path.join(__dirname, "script.js")
    );

});

// ========================================
// CORS CONFIGURATION
// ========================================

app.use(
    ["/api/activity", "/api/beautify"],
    (req, res, next) => {

        const origin = req.headers.origin;

        if (origin) {

            if (!allowedOrigins.has(origin)) {

                return res.status(403).json({

                    success: false,

                    message: "Origin not allowed."

                });

            }

            res.setHeader(
                "Access-Control-Allow-Origin",
                origin
            );

            res.setHeader(
                "Vary",
                "Origin"
            );

        }

        res.setHeader(
            "Access-Control-Allow-Methods",
            "POST, OPTIONS"
        );

        res.setHeader(
            "Access-Control-Allow-Headers",
            "Content-Type"
        );

        if (req.method === "OPTIONS") {

            return res.sendStatus(204);

        }

        next();

    }
);

// ========================================
// SAVE STUDENT ACTIVITY
// ========================================

app.post("/api/activity", async (req, res) => {

    if (!db) {

        return res.status(503).json({

            success: false,

            message: "Firebase is not configured."

        });

    }

    if (
        !checkRateLimit(
            activityLimits,
            req.ip,
            120
        )
    ) {

        return res.status(429).json({

            success: false,

            message: "Too many activity requests."

        });

    }

    try {

        const body = req.body || {};

        const rollNumber = String(
            body.rollNumber || ""
        ).trim().toUpperCase();

        const name = String(
            body.name || ""
        ).trim();

        const activity = String(
            body.activity || ""
        ).trim().toLowerCase();

        const sessionId = String(
            body.sessionId || ""
        ).trim();

        // VALIDATE ROLL NUMBER

        const rollMatch = rollNumber.match(
            /^24102A05(\d{4})$/
        );

        if (
            !rollMatch ||
            Number(rollMatch[1]) < 1 ||
            Number(rollMatch[1]) > 58
        ) {

            return res.status(400).json({

                success: false,

                message: "Invalid roll number."

            });

        }

        // VALIDATE STUDENT NAME

        if (!name || name.length > 80) {

            return res.status(400).json({

                success: false,

                message: "Invalid student name."

            });

        }

        // VALIDATE ACTIVITY

        if (!allowedActivities.has(activity)) {

            return res.status(400).json({

                success: false,

                message: "Invalid activity."

            });

        }

        // VALIDATE SESSION ID

        if (
            !sessionId ||
            !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)
        ) {

            return res.status(400).json({

                success: false,

                message: "Invalid session ID."

            });

        }

        // STUDENT ACTIVITY DATA

        const activityData = {

            rollNumber: rollNumber,

            name: name,

            activity: activity,

            sessionId: sessionId,

            timestamp: FieldValue.serverTimestamp()

        };

        // PRACTICE ACTIVITY

        if (activity === "practice") {

            activityData.mode = "Practice";

        }

        // AUTOTYPE ACTIVITY

        if (activity === "autotype") {

            activityData.mode = "AutoType";

        }

        // RUN ACTIVITY

        if (activity === "run") {

            const mode = String(
                body.mode || ""
            ).toLowerCase();

            if (
                mode !== "practice" &&
                mode !== "autotype" &&
                mode !== "prank"
            ) {

                return res.status(400).json({

                    success: false,

                    message: "Invalid coding mode."

                });

            }

            if (
                typeof body.code !== "string" ||
                !body.code.trim() ||
                Buffer.byteLength(body.code) > MAX_CODE_SIZE
            ) {

                return res.status(400).json({

                    success: false,

                    message: "Invalid Java source code."

                });

            }

            activityData.mode =
                mode === "practice"

                    ? "Practice"

                    : "AutoType";

            activityData.language = "Java";

            activityData.code = body.code;

        }

        // SAVE ACTIVITY TO FIRESTORE

        await db.collection(
            "studentActivities"
        ).add(activityData);

        res.status(201).json({

            success: true,

            message: "Activity recorded."

        });

    } catch (error) {

        console.error(

            "Firebase activity error:",

            error.message

        );

        res.status(500).json({

            success: false,

            message: "Unable to record activity."

        });

    }

});

// ========================================
// JAVA BEAUTIFY CONFIGURATION
// ========================================

let prettierModule = null;

async function getJavaFormatter() {

    if (!prettierModule) {

        prettierModule = await import(
            "prettier"
        );

    }

    return prettierModule;

}

// ========================================
// BEAUTIFY JAVA CODE API
// ========================================

app.post("/api/beautify", async (req, res) => {

    // RATE LIMIT

    if (
        !checkRateLimit(
            formatterLimits,
            req.ip,
            30
        )
    ) {

        return res.status(429).json({

            success: false,

            message: "Too many formatting requests. Please try again later."

        });

    }

    const code = req.body?.code;

    // VALIDATE SOURCE CODE

    if (
        typeof code !== "string" ||
        !code.trim()
    ) {

        return res.status(400).json({

            success: false,

            message: "Please enter some Java code."

        });

    }

    // CHECK CODE SIZE

    if (
        Buffer.byteLength(code) >
        MAX_CODE_SIZE
    ) {

        return res.status(400).json({

            success: false,

            message: "Source code size limit exceeded."

        });

    }

    // CHECK FORMATTER CAPACITY

    if (
        activeFormatters >=
        MAX_ACTIVE_FORMATTERS
    ) {

        return res.status(429).json({

            success: false,

            message: "Formatter is busy. Please try again."

        });

    }

    activeFormatters++;

    try {

        // LOAD JAVA FORMATTER

        const prettier =
            await getJavaFormatter();

        // FORMAT JAVA CODE

        const formattedCode =
            await prettier.format(
                code,
                {
                    parser: "java",

                    plugins: [
                        "prettier-plugin-java"
                    ],

                    tabWidth: 4,

                    useTabs: false,

                    printWidth: 100,

                    endOfLine: "lf"

                }
            );

        // RETURN FORMATTED CODE

        return res.status(200).json({

            success: true,

            code: formattedCode,

            message: "Code beautified successfully."

        });

    } catch (error) {

        // DO NOT LOG STUDENT SOURCE CODE

        console.error(
            "Java formatter failed:",
            error.name
        );

        if (
            error.code === "ERR_MODULE_NOT_FOUND" ||
            error.code === "MODULE_NOT_FOUND"
        ) {

            return res.status(503).json({

                success: false,

                message: "Java formatter is not installed."

            });

        }

        return res.status(400).json({

            success: false,

            message: "Unable to beautify Java code. Check your syntax."

        });

    } finally {

        activeFormatters--;

    }

});

// ========================================
// HEALTH CHECK
// ========================================

app.get("/health", (req, res) => {

    res.status(200).json({

        status: "online",

        service: "AMIH Compiler",

        executionConfigured: Boolean(
            process.env.E2B_API_KEY &&
            process.env.E2B_TEMPLATE
        ),

        firebaseConfigured: Boolean(db),

        beautifyEnabled: true,

        activePrograms: activePrograms,

        activeFormatters: activeFormatters

    });

});

// ========================================
// WEBSOCKET CONNECTION
// ========================================

wss.on("connection", (ws) => {

    let sandbox = null;
    let command = null;

    let running = false;
    let stopped = false;
    let acceptingInput = false;

    let outputSize = 0;
    let timer = null;

    // ========================================
    // SEND MESSAGE
    // ========================================

    function send(type, data = {}) {

        if (
            ws.readyState === WebSocket.OPEN
        ) {

            ws.send(JSON.stringify({

                type,

                ...data

            }));

        }

    }

    // ========================================
    // SEND OUTPUT
    // ========================================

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

    // ========================================
    // STOP PROGRAM
    // ========================================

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

    // ========================================
    // RUN JAVA PROGRAM
    // ========================================

    async function compileJava(code) {

        if (running) return;

        // EMPTY CODE CHECK

        if (!code.trim()) {

            send("error", {

                data: "Please enter some Java code."

            });

            send("finished", {

                exitCode: 1

            });

            return;

        }

        // SOURCE CODE SIZE CHECK

        if (
            Buffer.byteLength(code) >
            MAX_CODE_SIZE
        ) {

            send("error", {

                data: "Source code size limit exceeded."

            });

            send("finished", {

                exitCode: 1

            });

            return;

        }

        // SERVER CAPACITY CHECK

        if (
            activePrograms >=
            MAX_ACTIVE_PROGRAMS
        ) {

            send("error", {

                data: "Server is busy. Please try again."

            });

            send("finished", {

                exitCode: 1

            });

            return;

        }

        // E2B CONFIGURATION CHECK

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

        // EXECUTION TIME LIMIT

        timer = setTimeout(() => {

            send("error", {

                data: "Execution time limit exceeded."

            });

            void stopProgram();

        }, 120000);

        let exitCode = 1;

        try {

            // LOAD E2B

            const { Sandbox } =
                await import("e2b");

            // CREATE SANDBOX

            sandbox = await Sandbox.create(

                process.env.E2B_TEMPLATE,

                {
                    timeoutMs: 120000,

                    allowInternetAccess: false
                }

            );

            if (stopped) return;

            // CREATE JAVA SOURCE FILE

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

            // COMPILATION FAILED

            if (compileResult.exitCode !== 0) {

                exitCode =
                    compileResult.exitCode;

                return;

            }

            if (stopped) return;

            // EXECUTE JAVA

            command =
                await sandbox.commands.run(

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

            // WAIT FOR PROGRAM COMPLETION

            const result =
                await command.wait();

            exitCode = result.exitCode;

        } catch (error) {

            if (!stopped) {

                if (
                    typeof error.exitCode === "number"
                ) {

                    exitCode = error.exitCode;

                    send("error", {

                        data:
                            "Java program exited with code " +
                            exitCode

                    });

                } else {

                    send("error", {

                        data: "Execution service error."

                    });

                    console.error(
                        error.message
                    );

                }

            }

        } finally {

            // CLEAR EXECUTION TIMER

            clearTimeout(timer);

            timer = null;

            acceptingInput = false;

            // DESTROY SANDBOX

            if (sandbox) {

                try {

                    await sandbox.kill();

                } catch (error) {

                    console.error(
                        error.message
                    );

                }

            }

            sandbox = null;

            command = null;

            running = false;

            activePrograms--;

            // SEND FINAL STATUS

            if (stopped) {

                send("stopped");

            } else {

                send("finished", {

                    exitCode: exitCode

                });

            }

        }

    }

    // ========================================
    // RECEIVE CLIENT MESSAGES
    // ========================================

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

            // ========================================
            // START PROGRAM
            // ========================================

            case "start":

                if (running) break;

                if (
                    typeof message.code === "string"
                ) {

                    void compileJava(
                        message.code
                    );

                } else {

                    send("error", {

                        data: "Invalid Java source code."

                    });

                    send("finished", {

                        exitCode: 1

                    });

                }

                break;

            // ========================================
            // RUNTIME INPUT
            // ========================================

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

            // ========================================
            // STOP PROGRAM
            // ========================================

            case "stop":

                if (running) {

                    await stopProgram();

                } else {

                    send("stopped");

                }

                break;

            // ========================================
            // UNKNOWN REQUEST
            // ========================================

            default:

                send("error", {

                    data: "Unknown request type."

                });

        }

    });

    // ========================================
    // CONNECTION CLOSED
    // ========================================

    ws.on("close", () => {

        if (running) {

            void stopProgram();

        }

    });

    // ========================================
    // CONNECTION ERROR
    // ========================================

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

// ========================================
// START SERVER
// ========================================

const HOST = IS_RENDER

    ? "0.0.0.0"

    : "127.0.0.1";

server.listen(PORT, HOST, () => {

    console.log(
        "================================"
    );

    console.log(
        "AMIH Compiler Server is running!"
    );

    console.log(
        `Port: ${PORT}`
    );

    console.log(
        `Host: ${HOST}`
    );

    console.log(
        "Password-free frontend enabled"
    );

    console.log(

        `Firebase: ${db ? "Connected" : "Not configured"}`

    );

    console.log(
        "Personal Snippets: Frontend storage"
    );

    console.log(
        "Java Beautify API: Enabled"
    );

    console.log(
        "================================"
    );

    if (!IS_RENDER) {

        console.log(

            `http://127.0.0.1:${PORT}`

        );

    }

});