#!/bin/bash
MASTER_BRANCH=origin/master

DESCRIPTION=($(git describe --dirty="+" --tags --long --match="v*.*" --exclude="v*[!0-9.]*" --exclude="v*.*.*" 2>/dev/null | sed -e 's@^v@@;s@-g@ @;s@-\([^-]*\)$@ \1@' || echo "" ) )

if [ -z "${DESCRIPTION[0]}" ]; then
    DESCRIPTION=(0.0 $(git rev-list --count HEAD) $(git rev-parse --short HEAD))
fi
MAJOR_MINOR="${DESCRIPTION[0]}"
COUNT="${DESCRIPTION[1]}"
BRANCH_COUNT="$(git log --oneline ${MASTER_BRANCH}..HEAD | wc -l | tr -d '[:space:]')"
if [ "${BRANCH_COUNT}" = "0" ]; then
    echo -n "${MAJOR_MINOR}.${COUNT}"
else
    MASTER_COUNT="$[${COUNT} - ${BRANCH_COUNT}]"
    echo -n "${MAJOR_MINOR}.${MASTER_COUNT}-${BRANCH_COUNT}"
fi
