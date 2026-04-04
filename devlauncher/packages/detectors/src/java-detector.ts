import type { ProjectType } from "@devlauncher/shared";
import type { Detector, SuggestedLaunchProfile } from "@devlauncher/shared";

function parseXml(raw: string | null, tag: string): string | null {
  if (!raw) return null;
  const re = new RegExp(`<${tag}>\\s*([^<]+)\\s*</${tag}>`, "i");
  const m = raw.match(re);
  return m?.[1]?.trim() ?? null;
}

function pomHasDep(raw: string, groupArtifact: string): boolean {
  return raw.toLowerCase().includes(groupArtifact.toLowerCase());
}

function gradleHasDep(raw: string, dep: string): boolean {
  return raw.toLowerCase().includes(dep.toLowerCase());
}

export const javaDetector: Detector = async ({ signature, readFile }) => {
  const isMaven = signature.hasPomXml;
  const isGradle = signature.hasBuildGradle || signature.hasBuildGradleKts;
  if (!isMaven && !isGradle) return null;

  let type: ProjectType = "java_web_app";
  let framework: string | null = null;
  let projectName: string | null = null;

  if (isMaven) {
    const pom = await readFile("pom.xml");
    if (!pom) return null;

    projectName = parseXml(pom, "artifactId");

    if (
      pomHasDep(pom, "spring-boot-starter-web") ||
      pomHasDep(pom, "spring-boot-starter")
    ) {
      framework = "Spring Boot";
    } else if (pomHasDep(pom, "quarkus")) {
      framework = "Quarkus";
    } else if (pomHasDep(pom, "micronaut")) {
      framework = "Micronaut";
    } else if (
      pomHasDep(pom, "javax.servlet") ||
      pomHasDep(pom, "jakarta.servlet")
    ) {
      framework = "Jakarta EE";
    }
  }

  if (isGradle) {
    const gradleFile = signature.hasBuildGradleKts
      ? "build.gradle.kts"
      : "build.gradle";
    const gradle = await readFile(gradleFile);
    if (!gradle) return null;

    const settings =
      (await readFile("settings.gradle.kts")) ??
      (await readFile("settings.gradle"));
    if (settings) {
      const nameMatch = settings.match(
        /rootProject\.name\s*=\s*["']([^"']+)["']/,
      );
      projectName = nameMatch?.[1]?.trim() ?? null;
    }

    if (
      gradleHasDep(gradle, "spring-boot") ||
      gradleHasDep(gradle, "org.springframework.boot")
    ) {
      framework = "Spring Boot";
    } else if (gradleHasDep(gradle, "quarkus")) {
      framework = "Quarkus";
    } else if (gradleHasDep(gradle, "micronaut")) {
      framework = "Micronaut";
    } else if (gradleHasDep(gradle, "ktor")) {
      framework = "Ktor";
      type = "java_api";
    }
  }

  if (!framework) {
    type = "java_api";
  }

  const isKotlin =
    signature.hasBuildGradleKts ||
    (await readFile("build.gradle"))?.includes("kotlin") === true ||
    (await readFile("build.gradle.kts"))?.includes("kotlin") === true;
  const language = isKotlin ? "Kotlin" : "Java";

  const profiles: SuggestedLaunchProfile[] = [];
  const port = 8080;

  if (isMaven) {
    const hasMvnw =
      (await readFile("mvnw")) !== null ||
      (await readFile("mvnw.cmd")) !== null;
    const cmd = hasMvnw
      ? typeof process !== "undefined" && process.platform === "win32"
        ? ".\\mvnw.cmd"
        : "./mvnw"
      : "mvn";

    if (framework === "Spring Boot") {
      profiles.push({
        name: "spring-boot:run",
        kind: "command",
        command: cmd,
        args: ["spring-boot:run"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else if (framework === "Quarkus") {
      profiles.push({
        name: "quarkus:dev",
        kind: "command",
        command: cmd,
        args: ["quarkus:dev"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else if (framework === "Micronaut" || framework === "Jakarta EE") {
      profiles.push({
        name: "run",
        kind: "command",
        command: cmd,
        args: ["compile", "exec:java"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else {
      profiles.push({
        name: "run",
        kind: "command",
        command: cmd,
        args: ["compile", "exec:java"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [],
        expectedUrls: [],
        isDefault: true,
      });
    }
  }

  if (isGradle) {
    const hasGradlew = signature.hasGradlew;
    const cmd = hasGradlew
      ? typeof process !== "undefined" && process.platform === "win32"
        ? ".\\gradlew.bat"
        : "./gradlew"
      : "gradle";

    if (framework === "Spring Boot") {
      profiles.push({
        name: "bootRun",
        kind: "command",
        command: cmd,
        args: ["bootRun"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else if (framework === "Quarkus") {
      profiles.push({
        name: "quarkusDev",
        kind: "command",
        command: cmd,
        args: ["quarkusDev"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else if (
      framework === "Micronaut" ||
      framework === "Ktor" ||
      framework === "Jakarta EE"
    ) {
      profiles.push({
        name: "run",
        kind: "command",
        command: cmd,
        args: ["run"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [port],
        expectedUrls: [`http://localhost:${port}`],
        isDefault: true,
      });
    } else {
      profiles.push({
        name: "run",
        kind: "command",
        command: cmd,
        args: ["run"],
        exePath: null,
        workingDirectory: ".",
        env: {},
        expectedPorts: [],
        expectedUrls: [],
        isDefault: true,
      });
    }
  }

  return {
    type,
    framework,
    language,
    confidence: framework ? 0.95 : 0.7,
    suggestedLaunchProfiles: profiles,
    metadata: projectName ? { projectName } : {},
  };
};
