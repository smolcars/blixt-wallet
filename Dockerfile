# Linux amd64 toolchain only. The build receives the tagged source via git archive.
FROM docker.io/library/buildpack-deps:bookworm@sha256:7b33840603e93b1a5ce7bcca1ea536e8bfcc2c2916f176a361641678fb125e4a

ENV LANG=C.UTF-8 LC_ALL=C.UTF-8 TZ=UTC \
    JAVA_HOME=/opt/jdk ANDROID_HOME=/opt/android \
    HOME=/tmp/blixt-android/home GRADLE_USER_HOME=/tmp/blixt-android/gradle
ENV PATH="/opt/jdk/bin:/opt/android/build-tools/36.0.0:/opt/android/platform-tools:${PATH}"

COPY .node-version .bun-version /opt/
RUN set -eu; \
    fetch() { curl -qfsSL --retry 4 --retry-all-errors --connect-timeout 30 -o /tmp/download "$1"; \
              echo "$2  /tmp/download" | sha256sum -c -; }; \
    mkdir -p "$JAVA_HOME" "$ANDROID_HOME"/platforms "$ANDROID_HOME"/build-tools "$ANDROID_HOME"/ndk "$ANDROID_HOME"/cmake; \
    fetch https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21.1_2.tar.gz \
      0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4; \
    tar xzf /tmp/download --strip-components=1 -C "$JAVA_HOME"; \
    node=$(tr -d '\r\n' < /opt/.node-version); \
    fetch "https://nodejs.org/dist/v$node/node-v$node-linux-x64.tar.xz" \
      d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2; \
    tar xJf /tmp/download --strip-components=1 -C /usr/local; \
    bun=$(tr -d '\r\n' < /opt/.bun-version); \
    fetch "https://github.com/oven-sh/bun/releases/download/bun-v$bun/bun-linux-x64-baseline.zip" \
      abe346f63414547cdf6b35b7a649a490c728b93d006226156923918a84c0e59b; \
    unzip -qj /tmp/download '*/bun' -d /usr/local/bin; \
    ln -s bun /usr/local/bin/bunx; \
    cd "$ANDROID_HOME"; \
    sdk=https://dl.google.com/android/repository; \
    fetch "$sdk/platform-36_r02.zip" \
      37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e; \
    unzip -q /tmp/download -d platforms; \
    fetch "$sdk/platform-tools_r37.0.4-linux.zip" \
      dc3b78d8707b2163a510bc6a4715315e7735df71282d5112544fceeb96ad9ec8; \
    unzip -q /tmp/download; \
    fetch "$sdk/build-tools_r36_linux.zip" \
      5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b; \
    unzip -q /tmp/download -d build-tools; \
    mv build-tools/android-16 build-tools/36.0.0; \
    fetch "$sdk/build-tools_r35_linux.zip" \
      bd3a4966912eb8b30ed0d00b0cda6b6543b949d5ffe00bea54c04c81e1561d88; \
    unzip -q /tmp/download -d build-tools; \
    mv build-tools/android-15 build-tools/35.0.0; \
    fetch "$sdk/cmake-3.22.1-linux.zip" \
      9196644852a978012caf7a4067ba1898debf6cc204c3341562771e31080d6869; \
    unzip -q /tmp/download -d cmake/3.22.1; \
    fetch "$sdk/android-ndk-r28c-linux.zip" \
      dfb20d396df28ca02a8c708314b814a4d961dc9074f9a161932746f815aa552f; \
    unzip -q /tmp/download -d ndk; \
    mv ndk/android-ndk-r28c ndk/28.2.13676358; \
    rm /tmp/download; \
    java -version; node -v; bun -v; apksigner version

# Android writes package.xml next to the extracted SDK archives on first use.
RUN useradd --uid 1000 --no-log-init --no-create-home --home-dir "$HOME" --shell /usr/sbin/nologin blixt && \
    cd "$ANDROID_HOME" && chown blixt platforms/android-36 platform-tools build-tools/* cmake/* ndk/*
USER blixt
WORKDIR /tmp
CMD ["bash", "-ec", "mkdir -p /tmp/blixt-android/wallet && cd /tmp/blixt-android/wallet && tar -xf - && exec bash scripts/build-android.sh"]
