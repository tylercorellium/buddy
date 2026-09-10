#!/bin/bash
#
# CI entry point: build the .deb, repackage its filesystem as a tarball, and
# upload the tarball to the GitLab generic package registry.
#
# Output: output/debs/corellium-mcp_<version>_<arch>.deb  (consumed by the
#           move_debs_to_apt_repo job) and
#         output/debs/<sha>-corellium-mcp-build.tar.gz (uploaded here,
#           consumed by packaging/package-build.sh download_asset).
#
# Always rebuilds. Re-running a commit re-uploads the tarball (the generic
# registry accepts duplicate filenames and download_asset takes the newest) and
# republishing the debs is a no-op because move_debs_to_apt_repo uses cp -n.

set -ex

if [ -z "$CI_COMMIT_SHA" ]; then
    echo "Missing GitLab Commit SHA env variable. Using HEAD instead..."
    CI_COMMIT_SHA=$(git rev-parse HEAD)
fi

PACKAGE_NAME="corellium-mcp"
FULL_FILE_NAME="${CI_COMMIT_SHA}-${PACKAGE_NAME}-build.tar.gz"
ARTIFACTS_URL="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/packages/generic/${CI_PROJECT_NAME}/artifacts"

# Set dir variables
SCRIPTS_DIR=$(realpath $(dirname -- "${BASH_SOURCE:-0}"))
SOURCE_DIR=$(realpath "${SCRIPTS_DIR}/..")
OUTPUT_DIR="${SOURCE_DIR}/output/debs"
VERSION=$(${SCRIPTS_DIR}/version.sh)
NODE_V=$(cat "${SOURCE_DIR}/.nvmrc")

# Build deb
rm -rf "${SOURCE_DIR}/output"
mkdir -p "${OUTPUT_DIR}"
OUTPUT_DIR="${OUTPUT_DIR}" "${SCRIPTS_DIR}/deb.sh" --no-docker --clean

# Extract tarballs from debs. The systemd unit moves from /lib to /etc because
# packaging installs this tree over a running cluster, where units live in
# /etc/systemd/system.
TEMP_STAGE_DIR=$(mktemp -d)
pushd ${TEMP_STAGE_DIR}
  TARBALL_STAGE_DIR="${PACKAGE_NAME}_${CI_COMMIT_SHA}_build"
  mkdir ${TARBALL_STAGE_DIR}
  # debian/control is Architecture: any and deb.sh cross-compiles for arm64, so
  # the deb is corellium-mcp_<version>_<arch>.deb, not corellium-mcp.deb. The
  # _${VERSION}_ infix matches only the main deb (not corellium-mcp-source-maps).
  DEB_FILE=$(ls "${OUTPUT_DIR}/${PACKAGE_NAME}_${VERSION}_"*.deb)
  dpkg-deb -R "${DEB_FILE}" "${TARBALL_STAGE_DIR}"
  rm -rf "${TARBALL_STAGE_DIR}/DEBIAN"
  mkdir -p "${TARBALL_STAGE_DIR}/etc/systemd"
  mv "${TARBALL_STAGE_DIR}/lib/systemd/system" "${TARBALL_STAGE_DIR}/etc/systemd/system"
  rm -rf "${TARBALL_STAGE_DIR}/lib"
  tar -zcf "${OUTPUT_DIR}/${FULL_FILE_NAME}" -C "${TARBALL_STAGE_DIR}" .
popd
rm -rf "${TEMP_STAGE_DIR}"

# If running from GitLab, upload to the artifact registry
if [ -z "$CI_JOB_TOKEN" ] || [ -z "$CI_API_V4_URL" ] || [ -z "$CI_PROJECT_ID" ] || [ -z "$CI_PROJECT_NAME" ] || [ -z "$CI_COMMIT_SHA" ]; then
    echo "GitLab environment variables missing. Skipping artifact upload..."
else
    echo "Uploading artifact"
    curl -k --location --fail --upload-file "${OUTPUT_DIR}/${FULL_FILE_NAME}" --header "JOB-TOKEN: ${CI_JOB_TOKEN}" "${ARTIFACTS_URL}/${FULL_FILE_NAME}"
fi
