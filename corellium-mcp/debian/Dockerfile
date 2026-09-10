FROM git.corellium.co:5050/corellium/ci/docker/nodejs:22 AS base

RUN apt update && \
        DPKG_FRONTEND=noninteractive apt install -y devscripts debhelper build-essential crossbuild-essential-arm64 git-buildpackage && \
        rm -rf /var/cache/apt/archives /var/lib/apt/lists/*

RUN rm -rf /build && mkdir /build && chown 1000:1000 /build

USER 1000:1000
