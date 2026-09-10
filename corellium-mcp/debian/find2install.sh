#!/bin/bash

prepend="$1"

declare -A files

while IFS= read -r line; do
  # Check if line matches pattern "directory | file"
  if [[ "$line" =~ ^(.+)\ \|\ (.+)$ ]]; then
    dir="${BASH_REMATCH[1]}"
    file="${BASH_REMATCH[2]}"

    if [ -z "${files[$dir]}" ]; then
      files[$dir]="$file"
    else
      files[$dir]+=" $file"
    fi
  fi
done

# Process each directory
for dir in "${!files[@]}"; do
  # Remove "build/" prefix from directory
  sanitized_dir="${dir#build/}"

  # If the sanitized directory is just "build", remove it
  if [ "$sanitized_dir" == "build" ]; then
    sanitized_dir=""
  fi

  echo "${files[$dir]} $prepend/$sanitized_dir"
done
