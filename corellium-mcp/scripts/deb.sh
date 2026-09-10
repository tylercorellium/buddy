#!/usr/bin/env bash
#
# Build the corellium-mcp .deb.
#
# Input:  --clean               force a full debuild (no -nc)
#         --no-docker           build in the current environment instead of the
#                               debian/Dockerfile build image
# Output: corellium-mcp_<version>_<arch>.deb and
#         corellium-mcp-source-maps_<version>_<arch>.deb in $OUTPUT_DIR
#         (default ./output/debs).
#
# When RUN_DOCKER=yes (the default) this re-executes itself inside the build
# container with RUN_DOCKER=no; the real debuild happens in the else branch.

set -xe

SCRIPT_DIR=$(realpath "$(dirname -- "${BASH_SOURCE:-0}")")
SOURCE_DIR=$(realpath "${SCRIPT_DIR}/..")
VERSION=$(${SCRIPT_DIR}/version.sh)
ARGS=("$@")
: "${RUN_DOCKER=yes}"
: "${DEBUILD_CLEAN=if-needed}"
: "${ARCH=arm64}"
# Not ./dist: that is tsc's output and `npm run clean` (run by debian/rules'
# clean target) deletes it, which would unmount $OUTPUT_DIR mid-build.
: "${OUTPUT_DIR=${SOURCE_DIR}/output/debs/}"

while [[ $# -gt 0 ]]; do
    key="$1"
    case $key in
        --clean)
            shift
            DEBUILD_CLEAN=yes
        ;;
        --no-docker)
            shift
            RUN_DOCKER=no
        ;;
        *)
            echo "Ignoring unknown argument '$1'"
            shift
        ;;
    esac
done

DEBUILD=(debuild --preserve-env --no-lintian -us -uc -ui -b)
if [ "$RUN_DOCKER" = yes ]; then
    cat > .docker.env <<EOF
RUN_DOCKER=no
ARCH=$ARCH
OUTPUT_DIR=/output
DEBUILD_CLEAN=$DEBUILD_CLEAN
EOF
fi
if [ "$ARCH" = arm64 ]; then
    DEBUILD+=("-aarm64")
    export CC="aarch64-linux-gnu-gcc --sysroot=/opt/ubuntu-arm64-sysroot"
    export CXX="aarch64-linux-gnu-g++ --sysroot=/opt/ubuntu-arm64-sysroot"
    export LD="aarch64-linux-gnu-ld --sysroot=/opt/ubuntu-arm64-sysroot"
    export CROSS_COMPILE="aarch64-linux-gnu-"
    export CROSS="arm64"
    export $(dpkg-architecture -aarm64)
fi
if [ "$DEBUILD_CLEAN" = "no" ]; then
    DEBUILD+=("-nc")
fi
# Skip the dependency rebuild when node_modules already matches the lockfile it
# was built from.
if [ "$DEBUILD_CLEAN" = "if-needed" ] && which fakeroot > /dev/null; then
    if [ -d node_modules ] && [ -f .node_modules_built.txt ]; then
        fakeroot tar -cf - node_modules | sha1sum - package-lock.json > .node_modules_current.txt
        if diff -q .node_modules_current.txt .node_modules_built.txt; then
            DEBUILD+=("-nc")
            touch node_modules
        fi
    fi
fi

echo "Building..."
if [ "$RUN_DOCKER" = yes ]; then
    docker build . -f debian/Dockerfile -t corellium-mcp-build
    mkdir -p "$OUTPUT_DIR"/
    DOCKER_CMD=(docker run --ulimit "nofile=1024:1048576" --user=1000 --env-file=.docker.env --rm -v ~/.npmrc:/home/corellium/.npmrc:ro -v "${SOURCE_DIR}":/build/corellium-mcp -w /build/corellium-mcp -v "$OUTPUT_DIR:/output")
    if [ -f "${SOURCE_DIR}/.git" ]; then
        RAW_GIT_DIR=$(grep '^gitdir: ' .git | sed -e 's/^gitdir: //' -e 's/\.git\/.*/.git/')
        CONTAINER_GIT_DIR=$(${DOCKER_CMD[@]} corellium-mcp-build bash -c "cd /build/corellium-mcp; realpath -m '$RAW_GIT_DIR'")
        GIT_DIR=$(cd "$SOURCE_DIR"; realpath "$RAW_GIT_DIR")
        DOCKER_CMD+=(-v "${GIT_DIR}:${CONTAINER_GIT_DIR}:ro")
    fi
    ${DOCKER_CMD[@]} -it corellium-mcp-build ./scripts/deb.sh "${ARGS[@]}"
else
    mkdir -p "$OUTPUT_DIR"/
    rm -f debian/files debian/changelog
    dch --newversion="$VERSION" --create --controlmaint --distribution stable --package "corellium-mcp" "Not Tracked"
    gbp buildpackage --git-ignore-branch --git-ignore-new --git-builder="${DEBUILD[*]}" --git-no-create-orig
    if [ "$DEBUILD_CLEAN" = "if-needed" ] && which fakeroot > /dev/null; then
        fakeroot tar -cf - node_modules | sha1sum - package-lock.json > .node_modules_built.txt
    fi
    mv ../corellium-mcp_$VERSION* "$OUTPUT_DIR"
    mv ../corellium-mcp-source-maps_$VERSION* "$OUTPUT_DIR"
fi
