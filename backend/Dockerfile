# syntax=docker/dockerfile:1

# ---- Build stage ----
FROM maven:3.10-eclipse-temurin-25 AS build
WORKDIR /workspace

# Resolve dependencies first so they are cached between builds.
COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp dependency:go-offline

COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package -DskipTests \
    && cp target/swiftdrop-backend-*.jar app.jar

# ---- Runtime stage ----
FROM eclipse-temurin:25-jre-alpine
WORKDIR /app

# /data/proofs: proof-of-delivery photos. Mount a volume there; a new named volume copies this ownership.
RUN addgroup -S swiftdrop && adduser -S swiftdrop -G swiftdrop \
    && mkdir -p /data/proofs && chown swiftdrop:swiftdrop /data/proofs
COPY --from=build --chown=swiftdrop:swiftdrop /workspace/app.jar app.jar
USER swiftdrop

EXPOSE 8080
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75.0" \
    PROOF_STORAGE_DIR=/data/proofs

HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
    CMD wget -qO- http://localhost:8080/actuator/health/liveness > /dev/null || exit 1

ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
