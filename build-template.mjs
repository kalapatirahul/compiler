import { Template, defaultBuildLogger } from "e2b";

const template = Template()
    .fromUbuntu("24.04")
    .aptInstall(["openjdk-21-jdk-headless"])
    .runCmd("java -version && javac -version");

await Template.build(template, {
    alias: "amih-java",
    cpuCount: 2,
    memoryMB: 1024,
    onBuildLogs: defaultBuildLogger()
});